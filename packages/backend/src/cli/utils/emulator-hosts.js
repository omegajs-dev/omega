/**
 * The env vars that point a process's Firebase clients at the local emulators,
 * one per emulated service, from the resolved ports. Every service gets one,
 * an unconfigured emulator its classic port, so a test run or a seed reaches
 * loopback or nothing, never a real project's service.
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

/**
 * @param {object} ports - The resolved emulator name to port map.
 * @returns {object} Each host var, `127.0.0.1:<port>`.
 */
function emulatorHostsEnv(ports) {
  return Object.fromEntries(Object.entries(HOST_VARS).map(([name, variable]) => [variable, `127.0.0.1:${ports[name] || CLASSIC_PORTS[name]}`]));
}

module.exports = { emulatorHostsEnv };
