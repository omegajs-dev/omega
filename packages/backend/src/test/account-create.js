/**
 * Creating the seed's accounts on the emulator: each persona's auth user and
 * user doc, the import-only Google picker personas, and the api keys a test
 * signs in with, read back once they exist.
 */

const crypto = require('node:crypto');
const { mapLimited } = require('@omega.js/devkit/map-limited');
const { assertEmulator } = require('./emulator-admin.js');
const { GOOGLE_ACCOUNTS, getAccountDefinitions } = require('./account-table.js');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

// Deterministic password for EVERY seeded persona: boot the emulators, open an
// emulator-connected dev site, and sign in as any persona with email + this
// password. Personas only ever exist in the emulator (seeding wipes + recreates
// them), so a fixed password is safe.
const TEST_ACCOUNT_PASSWORD = 'omega-test-password';

// The most persona auth writes in flight at once. The functions emulator spawns
// one runtime worker per in-flight auth trigger and never caps the pool, so the
// runner's memory bounds how many it can hold.
const SEED_CONCURRENCY = 4;

// How long one auth trigger gets to write its doc. The functions emulator gives
// a cold worker 30s to load its code, and the event still has to run after that.
const TRIGGER_LIMIT_MS = 60000;

// How long recreateAccount's two waits get together. Its caller is a request, and
// the hosting emulator ends one at 60s, before a later error could be answered.
const RECREATE_LIMIT_MS = 50000;
const ON_CREATE_NEVER_COMPLETED = 'seed/on-create-never-completed';

/**
 * Fetch privateKeys for test accounts from Firestore
 * @param {object} admin - Firebase admin instance
 * @param {string} domain - Domain for email addresses (e.g., 'itwcreativeworks.com')
 * @param {object} [config] - @omega.js/backend config (resolves the first paid product)
 * @param {object} [extraAccounts] - Project-defined accounts from test/_init.js
 * @returns {Promise<object>} Account credentials with privateKeys
 */
async function fetchPrivateKeys(admin, domain, config, extraAccounts) {
  const definitions = getAccountDefinitions(domain, config, extraAccounts);
  const accounts = {};

  // Fetch all in parallel
  const entries = Object.entries(definitions);
  const results = await Promise.all(
    entries.map(async ([key, account]) => {
      const doc = await admin.firestore().doc(`users/${account.uid}`).get().catch((error) => {
        throw new Error(`Reading the ${key} account (users/${account.uid}): ${error.message}`, { cause: error });
      });

      if (doc.exists) {
        const data = doc.data();
        return {
          key,
          data: {
            uid: account.uid,
            email: account.email,
            privateKey: data.api?.privateKey || null,
            exists: true,
          },
        };
      }

      return {
        key,
        data: {
          uid: account.uid,
          email: account.email,
          privateKey: null,
          exists: false,
        },
      };
    })
  );

  // Convert array back to object
  for (const { key, data } of results) {
    accounts[key] = data;
  }

  return accounts;
}

/**
 * Create a single test account: its Auth user, the doc auth:on-create writes
 * for it, then the test properties merged over that doc. One try, and no
 * delete: a delete's auth:on-delete runs late and takes a newer record with it.
 * Assumes deleteTestUsers() was called first to ensure clean state
 * @param {object} admin - Firebase admin instance
 * @param {object} account - Account definition with uid, email, properties
 * @param {number} [limit] - How long auth:on-create gets, in ms
 * @returns {Promise<object>} Result { uid, email }
 */
async function createAccount(admin, account, limit = TRIGGER_LIMIT_MS) {
  assertEmulator(admin, { firestore: true, auth: true });
  const userRef = admin.firestore().doc(`users/${account.uid}`);

  // The deterministic password is the manual-signin surface (see TEST_ACCOUNT_PASSWORD).
  await admin.auth().createUser({
    uid: account.uid,
    email: account.email,
    password: TEST_ACCOUNT_PASSWORD,
    emailVerified: true,
  });

  // The api keys are the fields the tests require, so a doc without them is no finished on-create.
  const left = await docReaches(userRef, (data) => data?.metadata?.tag === 'auth:on-create' && data.api?.clientId && data.api?.privateKey, limit);

  // A persona that never completed means the trigger is not running: reporting it
  // created would hide a dead backend behind a green seed.
  if (left === 0) {
    throw errorWithCode(`auth:on-create never completed for ${account.email} within ${Math.round(limit / 1000)}s: the functions emulator loaded no functions, or the trigger failed (see dist/emulator.log)`, ON_CREATE_NEVER_COMPLETED);
  }

  // Merge test-specific properties (roles, subscription, etc.)
  await userRef.set(account.properties, { merge: true });

  return { uid: account.uid, email: account.email };
}

/**
 * Put one existing account back to its definition, for `POST /test/reset-account`:
 * delete it, wait for auth:on-delete to take its doc, and create it again. A doc
 * still there at the limit throws, since that on-delete would take the new one.
 * @param {object} admin - Firebase admin instance
 * @param {object} account - Account definition with uid, email, properties
 * @returns {Promise<object>} Result { uid, email }
 */
async function recreateAccount(admin, account) {
  assertEmulator(admin, { firestore: true, auth: true });

  // A reset that gave up waiting has deleted the user already: its on-delete is still the one to wait for.
  await admin.auth().deleteUser(account.uid).catch((error) => {
    if (error.code !== 'auth/user-not-found') throw error;
  });

  const left = await docReaches(admin.firestore().doc(`users/${account.uid}`), (data) => data === undefined, RECREATE_LIMIT_MS);
  if (left === 0) {
    throw new Error(`auth:on-delete never removed users/${account.uid} within ${RECREATE_LIMIT_MS / 1000}s (see dist/emulator.log)`);
  }

  return createAccount(admin, account, left);
}

/**
 * Prove the auth functions answer: create one throwaway account and wait for
 * its record. The wipe that follows clears it with the rest.
 * @param {object} admin - Firebase admin instance
 * @throws {Error} The same ON_CREATE_NEVER_COMPLETED a persona's dead trigger throws.
 */
async function waitForAuthTriggers(admin) {
  const id = crypto.randomBytes(4).toString('hex');
  await createAccount(admin, { uid: `_test-seed-ready-${id}`, email: `_test.seed-ready-${id}@example.com`, properties: {} });
}

/**
 * Import a FRESH auth record carrying a google.com provider so the Auth
 * emulator's Google sign-in picker lists it (the emulator refuses imports
 * over an existing uid, so the wipe's bulk clear comes first; these accounts
 * exist only via this import).
 * @param {object} admin - Firebase admin instance
 * @param {object} account - Definition with uid, resolved email, name
 */
async function importGoogleAccount(admin, account) {
  const result = await admin.auth().importUsers([{
    uid: account.uid,
    email: account.email,
    emailVerified: true,
    displayName: account.name || account.email,
    providerData: [{
      uid: `google-${account.uid}`,
      providerId: 'google.com',
      email: account.email,
      displayName: account.name || account.email,
    }],
  }]);

  if (result.failureCount > 0) {
    throw new Error(`importUsers (google provider): ${result.errors[0]?.error?.message || 'failed'}`);
  }
}

/**
 * Poll a user doc until an auth trigger has left it as `reached` wants it.
 * @param {object} userRef - The user's doc
 * @param {function(object|undefined): *} reached - Reads the doc's data, undefined when it is gone
 * @param {number} limit - How long it gets, in ms
 * @returns {Promise<number>} What is left of `limit` once the doc got there, 0 when it never did
 */
async function docReaches(userRef, reached, limit) {
  const pollInterval = 200;
  let left = limit;

  while (left > 0) {
    const start = Date.now();
    if (reached((await userRef.get()).data())) {
      return left;
    }
    await new Promise(resolve => setTimeout(resolve, pollInterval));

    // A look costs its real length, so slow reads on a busy machine never stretch the limit
    left -= Math.max(pollInterval, Date.now() - start);
  }

  return 0;
}

/**
 * Create all test accounts
 * Assumes deleteTestUsers() was called first to ensure clean state
 * @param {object} admin - Firebase admin instance
 * @param {string} domain - Domain for email addresses (e.g., 'itwcreativeworks.com')
 * @param {object} [config] - @omega.js/backend config (resolves the first paid product)
 * @param {object} [extraAccounts] - Project-defined accounts from test/_init.js
 * @returns {Promise<object>} Result with created/failed counts
 */
async function createTestAccounts(admin, domain, config, extraAccounts) {
  const definitions = getAccountDefinitions(domain, config, extraAccounts);
  const results = { created: [], failed: [] };

  await mapLimited(Object.entries(definitions), SEED_CONCURRENCY, async ([key, account]) => {
    try {
      await createAccount(admin, account);
      results.created.push({ id: key, uid: account.uid, email: account.email });
    } catch (error) {
      // The first dead trigger aborts the seed; a second persona only repeats its window.
      if (error.code === ON_CREATE_NEVER_COMPLETED) {
        throw error;
      }
      results.failed.push({ id: key, uid: account.uid, email: account.email, error: error.message });
    }
  });

  // Google picker personas: import-only (fresh uids; see GOOGLE_ACCOUNTS)
  await mapLimited(Object.values(GOOGLE_ACCOUNTS), SEED_CONCURRENCY, async (account) => {
    const email = account.email.replace('{domain}', domain);
    try {
      await importGoogleAccount(admin, { ...account, email });
      results.created.push({ id: account.id, uid: account.uid, email });
    } catch (error) {
      results.failed.push({ id: account.id, uid: account.uid, email, error: error.message });
    }
  });

  return {
    success: results.failed.length === 0,
    created: results.created.length,
    failed: results.failed.length,
    accounts: results.created,
    errors: results.failed,
  };
}

module.exports = {
  TEST_ACCOUNT_PASSWORD,
  SEED_CONCURRENCY,
  ON_CREATE_NEVER_COMPLETED,
  fetchPrivateKeys,
  createAccount,
  recreateAccount,
  waitForAuthTriggers,
  importGoogleAccount,
  createTestAccounts,
};
