/**
 * The clean slate every seed starts from: the whole emulator Firestore flushed,
 * the auth store cleared for the project this process writes to, and the
 * Realtime Database `_test` namespace removed, each guarded to the emulator.
 */

const { assertEmulator } = require('./emulator-admin.js');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

// The code of the error a refused bulk clear throws, as account-create.js names its own.
const AUTH_CLEAR_REFUSED = 'seed/auth-clear-refused';

/**
 * Flush the ENTIRE emulator Firestore: every top-level collection, recursively.
 *
 * SAFETY: this is destructive, so it throws before any call unless the
 * Firestore client itself is the emulator's (assertEmulator). The emulator DB is
 * entirely test data, so a full flush is the simplest correct clean slate.
 *
 * @param {object} admin - Firebase admin instance
 */
async function flushEmulatorFirestore(admin) {
  assertEmulator(admin, { firestore: true, ownApp: true });
  const firestore = admin.firestore();
  const collections = await firestore.listCollections();

  await Promise.all(collections.map((collectionRef) => firestore.recursiveDelete(collectionRef)));
}

/**
 * The project whose auth store the wipe clears.
 *
 * The bulk-clear URL names a PROJECT, and the Auth emulator answers 200 for a
 * project it has never heard of, so a wrong id reads as a successful wipe while
 * every account survives. The identity is the admin app's own project id;
 * GCLOUD_PROJECT must AGREE with it (the runner host seeds both from one id), and
 * a disagreement or nothing to resolve throws rather than report a wipe that never happened.
 * @param {object} [admin] - Firebase admin instance (its default app names the project).
 * @param {object} [options] - `options.env` is read for GCLOUD_PROJECT (default `process.env`).
 * @returns {string} The project id to clear.
 */
function resolveWipeProjectId(admin, { env = process.env } = {}) {
  let fromAdmin = null;
  try {
    fromAdmin = admin.app().options.projectId || null;
  } catch (e) {
    fromAdmin = null; // No admin, or no default app: the env is the only source left.
  }

  const fromEnv = env.GCLOUD_PROJECT || null;

  if (fromAdmin && fromEnv && fromAdmin !== fromEnv) {
    throw new Error(`Refusing to wipe: GCLOUD_PROJECT is "${fromEnv}" but this process reads and writes project "${fromAdmin}"; clearing "${fromEnv}" would report success while every account survives`);
  }

  const projectId = fromAdmin || fromEnv;
  if (!projectId) {
    throw new Error('Refusing to wipe: no project id to clear (neither the admin app nor GCLOUD_PROJECT names one); a default here clears a store this run never touches and reports success');
  }

  return projectId;
}

/**
 * Delete all test users (both Auth and Firestore), before a run, for a clean
 * slate: flushes the ENTIRE emulator Firestore (100% test data), then clears the
 * project's whole auth store. `test/_init.js`'s `setup()` reseeds fixtures afterward.
 * @param {object} admin - Firebase admin instance
 * @throws {Error} When any part is refused: a seed over a half-wiped emulator is no clean slate.
 */
async function deleteTestUsers(admin) {
  assertEmulator(admin, { firestore: true, auth: true, database: admin.database(), ownApp: true });

  // Wipe the entire emulator Firestore up front (guarded to emulator-only).
  await flushEmulatorFirestore(admin);

  // The emulator's bulk-clear REST API is the one way to clear accounts here: it
  // fires no event. A deleteUser() fires auth:on-delete, which runs late on a cold
  // emulator and says goodbye for the account createTestAccounts() just made.
  const projectId = resolveWipeProjectId(admin);
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${projectId}/accounts`, { method: 'DELETE' });
  if (!response.ok) {
    throw errorWithCode(`The Auth emulator refused to clear the accounts of project "${projectId}": ${response.status} ${await response.text()}`, AUTH_CLEAR_REFUSED);
  }

  // Realtime Database: wipe the `_test` namespace in full. The guard above proved
  // it is the emulator's, and emulatorAdmin always gives the app a database URL,
  // so a failed remove is a broken wipe and throws.
  await admin.database().ref('_test').remove();
}

module.exports = {
  AUTH_CLEAR_REFUSED,
  flushEmulatorFirestore,
  resolveWipeProjectId,
  deleteTestUsers,
};
