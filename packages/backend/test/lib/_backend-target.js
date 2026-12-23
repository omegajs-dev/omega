/**
 * The one scratch backend target a runner suite runs the real `omega test` in:
 * the bundled fixture project's brand and catalog on a demo project of its own,
 * fake admin keys, optional emulator port pins, and @omega.js/backend with its
 * firebase peers linked in as a brand installs them. Beside it, the verb started
 * in the target as its own process group, and a port another program holds.
 */
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const JSON5 = require('json5');
const { writeLinkedTree, verbEnv, startTestVerb, runTestVerb } = require('@omega.js/backend/test');
const { resolvePorts } = require('@omega.js/backend/config');
const { emulatorHostsEnv } = require('../../dist/cli/utils/emulator-hosts.js');

// The backend package, the monorepo it sits in, the fixture project whose brand a target takes, and the verb's CLI file.
const BACKEND = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(BACKEND, '..', '..');
const FIXTURE = path.join(BACKEND, 'src', 'test', 'fixtures', 'firebase-project');
const CLI_RUN = path.join(BACKEND, 'dist', 'cli', 'run.js');

// The emulators a config `ports` section pins.
const EMULATORS = ['auth', 'functions', 'firestore', 'database', 'hosting', 'storage', 'pubsub', 'ui'];

// What a backend verb child must not inherit besides verbEnv's drops: an outer run's emulator.
const DROPPED_ENV = [...Object.keys(emulatorHostsEnv({})), 'GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'FIREBASE_CONFIG'];

// An OMEGA_<NAME>_PORT var, the block a boot publishes into its process.
const PORT_VAR = /^OMEGA_[A-Z0-9]+_PORT$/;

// A target suite that leaves `suite-ran.txt` at the target root when it runs.
const MARK_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test } = require('@omega.js/backend/test');

test('the suite ran', () => {
  fs.writeFileSync(path.join(__dirname, '..', 'suite-ran.txt'), 'ran');
});
`;

/**
 * The fixture's config, as a scratch target of `projectId` declares it.
 * @param {string} projectId - The target's own demo project
 * @param {object} backend - Its `targets.backend` entry
 * @returns {string}
 */
function targetConfig(projectId, backend, ports) {
  const config = JSON5.parse(fs.readFileSync(path.join(FIXTURE, 'config', 'omega.json5'), 'utf8'));
  config.brand.id = 'runner-fixture';
  config.cloud.config = { ...config.cloud.config, projectId, authDomain: `${projectId}.firebaseapp.com`, storageBucket: `${projectId}.appspot.com` };
  config.targets = { backend };
  if (ports !== null) config.ports = ports;
  return JSON.stringify(config, null, 2);
}

/**
 * Emulator port pins nothing holds, wanted from a random base under every OS's
 * ephemeral range, so no outgoing connection takes one before the boot.
 * @returns {Promise<object>} Emulator name to port
 */
async function freePins() {
  const base = 20000 + crypto.randomInt(0, 1200) * 10;
  const { ports } = await resolvePorts({ wanted: Object.fromEntries(EMULATORS.map((name, at) => [name, base + at])) });
  return ports;
}

/**
 * Hold 127.0.0.1:`port` as another program would.
 * @param {number} port - The port
 * @returns {Promise<function(): Promise<void>>} Lets the port go; a second call is harmless
 */
async function holdPort(port) {
  const stranger = net.createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => stranger.once('error', reject).listen(port, '127.0.0.1', resolve));
  return () => new Promise((resolve) => { stranger.close(() => resolve()); });
}

/**
 * A port map as firebase.json's `emulators` declares it.
 * @param {object} ports - Emulator name to port
 * @returns {object} Emulator name to `{ port }`
 */
function emulatorsOn(ports) {
  return Object.fromEntries(Object.entries(ports).map(([name, port]) => [name, { port }]));
}

/**
 * A fresh scratch backend target holding `files`: a firebase one by default,
 * else a custom-server one, which boots no emulator.
 * @param {object} [files] - More `{ relativePath: content }` files of the target
 * @param {{custom?: boolean, ports?: object|null}} [options] - Whether the target is a custom-server backend, and its config's emulator port pins
 * @returns {string} The target's folder
 */
function backendTarget(files = {}, { custom = false, ports = null } = {}) {
  const projectId = `demo-runner-${crypto.randomBytes(4).toString('hex')}`;
  const fixture = (name) => fs.readFileSync(path.join(FIXTURE, name), 'utf8');
  const { peerDependencies } = require(path.join(BACKEND, 'package.json'));
  const firebaseFiles = custom ? {} : {
    'firebase.json': fixture('firebase.json'),
    '.firebaserc': JSON.stringify({ projects: { default: projectId } }),
    'database.rules.json': fixture('database.rules.json'),
    'firestore.indexes.json': fixture('firestore.indexes.json'),
    'storage.rules': fixture('storage.rules'),
  };
  return writeLinkedTree({
    ...firebaseFiles,
    'config/omega.json5': targetConfig(projectId, custom ? { type: 'backend', projectType: 'custom' } : { type: 'backend' }, ports),
    'package.json': JSON.stringify({ name: 'runner-fixture-backend', private: true, dependencies: { '@omega.js/backend': '*', ...peerDependencies } }),
    '.env': `OMEGA_ADMIN_KEY="runner-admin-key"\nOMEGA_WEBHOOK_KEY="runner-webhook-key"\nOMEGA_NAMESPACE="${crypto.randomUUID()}"\nUNSUBSCRIBE_HMAC_KEY="runner-hmac-key"\n`,
    'src/index.js': fixture(path.join('src', 'index.js')),
    ...files,
  }, 'omega-backend-target-', {
    '@omega.js/backend': BACKEND,
    'firebase-admin': path.join(REPO_ROOT, 'node_modules', 'firebase-admin'),
    'firebase-functions': path.join(REPO_ROOT, 'node_modules', 'firebase-functions'),
  });
}

/**
 * verbEnv's env for a verb child, also without DROPPED_ENV and any emulator port,
 * on the dist as built, plus `extra`.
 * @param {object} [extra] - Vars set over the rest
 * @returns {object}
 */
function childEnv(extra = {}) {
  return verbEnv({ OMEGA_SKIP_FRESHNESS: '1', ...extra }, (key) => DROPPED_ENV.includes(key) || PORT_VAR.test(key));
}

/**
 * Start `omega test <args>` in `dir` through startTestVerb, on childEnv's env.
 * @param {string} dir - The target
 * @param {string[]} args - The verb's arguments after `test`
 * @param {{env?: object, timeout: number, cli?: string}} options - Vars over childEnv's, the run's timeout, and the CLI file run (this package's own by default)
 * @returns {object} The kit's started child
 */
function startVerb(dir, args, { env = {}, timeout, cli = CLI_RUN }) {
  return startTestVerb(cli, dir, args, { env: childEnv(env), timeout });
}

/**
 * Run `omega test <args>` in `dir` to its end through runTestVerb, on childEnv's env.
 * @param {string} dir - The target
 * @param {string[]} args - The verb's arguments after `test`
 * @param {{env?: object, timeout: number, cli?: string}} options - Vars over childEnv's, the run's timeout, and the CLI file run
 * @returns {Promise<{status: number|null, pid: number, output: string, timedOut: boolean}>}
 */
function runVerb(dir, args, { env = {}, timeout, cli = CLI_RUN }) {
  return runTestVerb(cli, dir, args, { env: childEnv(env), timeout });
}

module.exports = { backendTarget, freePins, holdPort, emulatorsOn, startVerb, runVerb, childEnv, MARK_SUITE };
