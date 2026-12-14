/**
 * The one way a seed, the runner host or a CLI verb on the emulator gets
 * firebase-admin, and the one guard every seed step that deletes or writes
 * passes first. The guard reads the CLIENT each step is about to use, never
 * only the env: a Firestore client made before FIRESTORE_EMULATOR_HOST was
 * set stays bound to the real project.
 *
 *   emulatorAdmin(projectId, ports, storageBucket) -> firebase-admin, its default app the emulator's
 *   pointAtEmulator(projectId, ports, storageBucket) -> the same, this process's hosts and project set first
 *   assertEmulator(admin, { firestore, auth, database, ownApp }) -> throws, naming the project
 */
const { emulatorDatabaseUrl } = require('./emulator-database.js');
const { emulatorHostsEnv } = require('../cli/utils/emulator-hosts.js');

// The default apps emulatorAdmin made, the only ones a seed accepts.
const MADE = new WeakSet();

/**
 * firebase-admin with one default app of its own on the emulator. An app an
 * earlier step of this process opened (a target check's, on the real project)
 * is deleted, never reused: its clients would write to that project.
 * @param {string} projectId - The project the emulator booted with.
 * @param {object} ports - The resolved emulator ports (`database` read).
 * @param {string} [storageBucket] - The brand's `cloud.config.storageBucket`, what `admin.storage().bucket()` opens.
 * @returns {Promise<object>} firebase-admin, its default app the emulator's.
 */
async function emulatorAdmin(projectId, ports, storageBucket) {
  const admin = require('firebase-admin');
  await Promise.all(admin.apps.map((app) => app.delete()));
  MADE.add(admin.initializeApp({ projectId, databaseURL: emulatorDatabaseUrl(projectId, ports.database), storageBucket }));
  return admin;
}

/**
 * Point this process at the emulator: every emulated service's host var and
 * the project, then emulatorAdmin's app. For a process the run's env did not
 * already point (the emulator verb's boot seed, a CLI verb on the emulator).
 * @param {string} projectId - The project the emulator booted with.
 * @param {object} ports - The resolved emulator ports.
 * @param {string} [storageBucket] - As emulatorAdmin takes it.
 * @returns {Promise<object>} firebase-admin, its default app the emulator's.
 */
async function pointAtEmulator(projectId, ports, storageBucket) {
  Object.assign(process.env, emulatorHostsEnv(ports), { GCLOUD_PROJECT: projectId });
  return emulatorAdmin(projectId, ports, storageBucket);
}

// The app a step works through: firebase-admin's default one, or the app itself when a step is handed one.
const appOf = (admin) => (typeof admin.app === 'function' ? admin.app() : admin);

function refuse(admin, what, app = appOf(admin)) {
  // A stand-in admin may carry no options; the refusal still names what it can
  const project = app?.options?.projectId || process.env.GCLOUD_PROJECT || 'an unnamed project';
  throw new Error(`Seed refused: ${what}, so a write would reach the real "${project}"; nothing was written`);
}

/**
 * Throw, before any call, unless each client a seed step names is the local emulator's.
 * @param {object} admin - The firebase-admin the step uses (or one app of it).
 * @param {{firestore?: boolean, auth?: boolean, database?: object, ownApp?: boolean}} clients - Which to check: the
 *   app's Firestore client, Auth, the Realtime Database instance the step writes, and whether the app is emulatorAdmin's.
 */
function assertEmulator(admin, { firestore = false, auth = false, database = null, ownApp = false }) {
  if (ownApp && !MADE.has(appOf(admin))) {
    refuse(admin, 'its firebase-admin app was not made by emulatorAdmin');
  }
  if (firestore) {
    // A client that is not firebase-admin's own carries no settings to prove anything, so it is refused too
    const { servicePath, port } = admin.firestore()._settings || {};
    if (!process.env.FIRESTORE_EMULATOR_HOST || `${servicePath}:${port}` !== process.env.FIRESTORE_EMULATOR_HOST) {
      refuse(admin, `its Firestore client is bound to ${servicePath ? `${servicePath}:${port}` : 'the real host'}, not FIRESTORE_EMULATOR_HOST (${process.env.FIRESTORE_EMULATOR_HOST || 'unset'})`);
    }
  }
  if (auth && !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    refuse(admin, 'FIREBASE_AUTH_EMULATOR_HOST is unset');
  }
  if (database) {
    const host = new URL(database.ref().toString()).host;
    if (!process.env.FIREBASE_DATABASE_EMULATOR_HOST || host !== process.env.FIREBASE_DATABASE_EMULATOR_HOST) {
      refuse(admin, `its Realtime Database is ${host}, not FIREBASE_DATABASE_EMULATOR_HOST (${process.env.FIREBASE_DATABASE_EMULATOR_HOST || 'unset'})`, database.app);
    }
  }
}

module.exports = { emulatorAdmin, pointAtEmulator, assertEmulator };
