/**
 * The env one emulator boot hands its firebase child, and the temp folder that
 * boot has for itself: firebase-tools keeps the uploads, each worker's socket
 * and the hub's locator file in the temp folder, and deletes the uploads of
 * every stack sharing it as it stops.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { NO_REGISTRY } = require('@omega.js/devkit/npm-registry');
const { emulatorHostsEnv } = require('./emulator-hosts.js');
const { hubLocators } = require('./hub-locator.js');

// A stack's folder is `<temp folder>/<prefix><random>`. Short, since a worker's socket sits in it:
// macOS takes a socket path of 103 characters at most.
const STACK_TEMP_PREFIX = 'oemu-';

// The npm of a firebase child that runs functions. On each load of them firebase-tools asks npm for a newer
// firebase-functions, and its whole process stands still until npm answers. After some five seconds it has dropped
// the connection Firestore's next event is on, and that event never runs. No registry, no retry: npm answers at once.
const FIREBASE_NPM = Object.freeze({ ...NO_REGISTRY, npm_config_fetch_retries: '0' });

// How every firebase child reads the functions: through a file in its temp folder, never over a random port nobody asked for.
const FIREBASE_DISCOVERY = Object.freeze({ FIREBASE_FUNCTIONS_DISCOVERY_OUTPUT_PATH: 'true' });

/**
 * Every stack's folder in a temp folder.
 * @param {string} root - The temp folder; a missing one holds none.
 * @returns {string[]} Their paths.
 */
function stackFolders(root) {
  return (jetpack.list(root) || []).filter((name) => name.startsWith(STACK_TEMP_PREFIX)).map((name) => path.join(root, name));
}

/**
 * Remove the folder of each stack that was ended by force. The proof is the hub's
 * locator in it, naming a pid that is gone: a folder with none, or with one that runs
 * or could not be read, may be a stack another session is starting, so it stays.
 * @param {function(string): void} warn - The warning logger.
 */
function clearEndedStacks(warn) {
  for (const folder of stackFolders(os.tmpdir())) {
    const locators = hubLocators(folder);
    if (locators.length === 0 || !locators.every(({ pid, alive }) => pid !== null && !alive)) continue;
    try {
      fs.rmSync(folder, { recursive: true, force: true });
    } catch (error) {
      warn(`Could not remove the temp folder ${folder} an ended stack left (${error.message})`);
    }
  }
}

/**
 * Functions report `testing` here, so they skip external calls (email, SendGrid), and reach every
 * emulated service at a local address, one firebase-tools did not start too: that one answers
 * nothing, and no client falls through to the live project.
 * @param {object} emulatorPorts - This boot's resolved port map.
 * @param {object} options
 * @param {boolean} options.https - Whether the mkcert proxy fronts hosting.
 * @param {function(string): void} options.warn - The warning logger.
 * @param {object} [options.env] - The environment the child's is built over, which it does not change (default: process.env).
 * @returns {{env: object, removeTemp: function(): void}} The child's whole env, and what deletes its temp folder once the stack has ended.
 */
function stackEnv(emulatorPorts, { https, warn, env = process.env }) {
  clearEndedStacks(warn);
  const temp = makeTempDir(STACK_TEMP_PREFIX);
  const childEnv = {
    ...env,
    FORCE_COLOR: '1',
    OMEGA_ENVIRONMENT: 'testing',
    ...emulatorHostsEnv(emulatorPorts),
    // The folder as macOS and Linux name it, then as Windows does
    TMPDIR: temp.path(),
    TEMP: temp.path(),
    TMP: temp.path(),
    ...FIREBASE_NPM,
    ...FIREBASE_DISCOVERY,
  };

  // Internal calls loop through the HTTPS proxy under the local mkcert certificate, so the child
  // trusts that root. A value set in the shell wins, and only a host whose root is gone under
  // existing certs switches verification off.
  if (https) {
    const { mkcertCaRootPem } = require('@omega.js/devkit/local-https');
    const caPem = env.NODE_EXTRA_CA_CERTS || mkcertCaRootPem({ env });
    if (caPem) {
      childEnv.NODE_EXTRA_CA_CERTS = caPem;
    } else {
      childEnv.NODE_TLS_REJECT_UNAUTHORIZED = '0';
      warn('mkcert root CA not found: internal calls fall back to NODE_TLS_REJECT_UNAUTHORIZED=0 (Node will warn)');
    }
  }

  const removeTemp = () => {
    try {
      temp.remove();
    } catch (error) {
      warn(`Could not remove the stack's temp folder ${temp.path()} (${error.message})`);
    }
  };
  return { env: childEnv, removeTemp };
}

module.exports = { stackEnv, stackFolders, FIREBASE_NPM, FIREBASE_DISCOVERY };
