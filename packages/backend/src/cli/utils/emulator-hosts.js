/**
 * The data services every local boot emulates, and the env vars that point a
 * process's Firebase clients at them, from the resolved ports. One table holds
 * both, so a service that boots always has its address set. An unconfigured
 * emulator gets its classic port, so a test run or a seed reaches loopback or
 * nothing, never a real project's service.
 */
const { CLASSIC_PORTS } = require('@omega.js/config');

// Each emulated service's host var, as firebase-admin and the Google Cloud clients read it.
const HOST_VARS = {
  firestore: 'FIRESTORE_EMULATOR_HOST',
  auth: 'FIREBASE_AUTH_EMULATOR_HOST',
  database: 'FIREBASE_DATABASE_EMULATOR_HOST',
  storage: 'FIREBASE_STORAGE_EMULATOR_HOST',
  pubsub: 'PUBSUB_EMULATOR_HOST',
};

// The emulator names a boot hands firebase-tools' `--only`.
const EMULATED_SERVICES = Object.keys(HOST_VARS);

/**
 * @param {object} ports - The resolved emulator name to port map.
 * @returns {object} Each host var, `127.0.0.1:<port>`, and `STORAGE_EMULATOR_HOST`, the same
 *   Storage address as a URL: the one form the plain `@google-cloud/storage` client reads.
 */
function emulatorHostsEnv(ports) {
  const hosts = Object.fromEntries(Object.entries(HOST_VARS).map(([name, variable]) => [variable, `127.0.0.1:${ports[name] || CLASSIC_PORTS[name]}`]));
  return { ...hosts, STORAGE_EMULATOR_HOST: `http://${hosts[HOST_VARS.storage]}` };
}

module.exports = { EMULATED_SERVICES, emulatorHostsEnv };
