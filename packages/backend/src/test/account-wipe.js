/**
 * The clean slate every seed starts from: the whole emulator Firestore flushed,
 * the auth store cleared for the project this process writes to, and the
 * Realtime Database `_test` namespace removed, each guarded to the emulator.
 */

const { mapLimited } = require('@omega.js/devkit/map-limited');
const { assertEmulator } = require('./emulator-admin.js');
const { getAccountTable } = require('./account-table.js');
const { SEED_CONCURRENCY } = require('./account-create.js');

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
  const collections = await firestore.listCollections().catch(() => []);

  await Promise.all(
    collections.map((collectionRef) => firestore.recursiveDelete(collectionRef).catch(() => {}))
  );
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
 * @param {object} [env] - Environment to read GCLOUD_PROJECT from (defaults to process.env).
 * @returns {string} The project id to clear.
 */
function resolveWipeProjectId(admin, env) {
  let fromAdmin = null;
  try {
    fromAdmin = admin.app().options.projectId || null;
  } catch (e) {
    fromAdmin = null; // No admin, or no default app: the env is the only source left.
  }

  const fromEnv = (env || process.env).GCLOUD_PROJECT || null;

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
 * Auth test users of TEST_ACCOUNTS plus any project-defined accounts.
 * `test/_init.js`'s `setup()` reseeds fixtures afterward.
 * @param {object} admin - Firebase admin instance
 * @param {object} [extraAccounts] - Project-defined accounts from test/_init.js
 * @returns {Promise<object>} Result with deleted count
 */
async function deleteTestUsers(admin, extraAccounts) {
  assertEmulator(admin, { firestore: true, auth: true, database: admin.database(), ownApp: true });
  const results = { deleted: [], skipped: [], failed: [] };
  const allAccounts = getAccountTable(extraAccounts);

  // Wipe the entire emulator Firestore up front (guarded to emulator-only).
  await flushEmulatorFirestore(admin);

  // Clear auth users through the emulator's bulk-clear REST API, which fires no
  // event handlers. Individual deleteUser() calls each fire auth:on-delete
  // asynchronously, and a late one can clobber a doc createTestAccounts() just wrote.
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;

  if (authHost) {
    // Resolved OUTSIDE the try: an unresolvable/disagreeing project id must
    // abort the wipe, not fall through to the individual deletes below. The URL
    // is a no-op against any other project and the emulator answers 200 to it anyway.
    const projectId = resolveWipeProjectId(admin);

    try {
      const url = `http://${authHost}/emulator/v1/projects/${projectId}/accounts`;
      const response = await fetch(url, { method: 'DELETE' });

      // A refused clear is not a clear. Falling through to the individual
      // deletes below is the same recovery a transport error gets.
      if (!response.ok) {
        throw new Error(`Auth bulk-clear for project "${projectId}" answered ${response.status}`);
      }

      // Count all known accounts as deleted (the bulk API doesn't return per-user results)
      results.deleted = Object.values(allAccounts).map(a => a.uid);
    } catch (e) {
      // Bulk clear failed: fall back to individual deletes. Say why out loud:
      // the individual path races auth:on-delete (the documented flake), so a
      // silent downgrade turns a loud HTTP refusal into an unexplained flaky run.
      console.warn(`Auth bulk-clear failed (${e.message}); falling back to individual deletes, which can race auth:on-delete`);
      await _deleteAccountsIndividually(admin, allAccounts, results);
    }
  }

  // Realtime Database: wipe the `_test` namespace in full (the guard above proved
  // it is the emulator's). RTDB is optional for a project, so a failure is ignored.
  try {
    await admin.database().ref('_test').remove();
  } catch (e) {
    // RTDB not configured / no database URL: ignore.
  }

  return {
    success: results.failed.length === 0,
    deleted: results.deleted.length,
    skipped: results.skipped.length,
    failed: results.failed.length,
    errors: results.failed,
  };
}

async function _deleteAccountsIndividually(admin, allAccounts, results) {
  assertEmulator(admin, { firestore: true, auth: true, ownApp: true });
  await mapLimited(Object.values(allAccounts), SEED_CONCURRENCY, async (account) => {
    try {
      await admin.auth().deleteUser(account.uid);

      const maxWait = 10000;
      const interval = 200;
      let waited = 0;

      while (waited < maxWait) {
        const doc = await admin.firestore().doc(`users/${account.uid}`).get();
        if (!doc.exists) {
          break;
        }
        await new Promise(resolve => setTimeout(resolve, interval));
        waited += interval;
      }

      if (waited >= maxWait) {
        await admin.firestore().doc(`users/${account.uid}`).delete().catch(() => {});
      }

      results.deleted.push(account.uid);
    } catch (error) {
      if (error.code === 'auth/user-not-found') {
        await admin.firestore().doc(`users/${account.uid}`).delete().catch(() => {});
        results.skipped.push(account.uid);
      } else {
        results.failed.push({ uid: account.uid, error: error.message });
      }
    }
  });
}

module.exports = {
  flushEmulatorFirestore,
  resolveWipeProjectId,
  deleteTestUsers,
  _deleteAccountsIndividually,
};
