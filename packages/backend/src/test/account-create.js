/**
 * Creating the seed's accounts on the emulator: each persona's auth user and
 * user doc, the import-only Google picker personas, and the api keys a test
 * signs in with, read back once they exist.
 */

const { mapLimited } = require('@omega.js/devkit/map-limited');
const { assertEmulator } = require('./emulator-admin.js');
const { GOOGLE_ACCOUNTS, getAccountDefinitions } = require('./account-table.js');

// Deterministic password for EVERY seeded persona: boot the emulators, open an
// emulator-connected dev site, and sign in as any persona with email + this
// password. Personas only ever exist in the emulator (seeding wipes + recreates
// them), so a fixed password is safe.
const TEST_ACCOUNT_PASSWORD = 'omega-test-password';

// The most persona auth writes in flight at once. The functions emulator spawns
// one runtime worker per in-flight auth trigger and never caps the pool, so the
// runner's memory bounds how many it can hold.
const SEED_CONCURRENCY = 4;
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
      try {
        const doc = await admin.firestore().doc(`users/${account.uid}`).get();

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
      } catch (error) {
        console.error(`Error fetching account ${key}:`, error.message);
        return {
          key,
          data: {
            uid: account.uid,
            email: account.email,
            privateKey: null,
            exists: false,
            error: error.message,
          },
        };
      }
    })
  );

  // Convert array back to object
  for (const { key, data } of results) {
    accounts[key] = data;
  }

  return accounts;
}

/**
 * Create a single test account
 * Assumes deleteTestUsers() was called first to ensure clean state
 * Creates Firebase Auth user, waits for auth:on-create, then merges test properties
 * @param {object} admin - Firebase admin instance
 * @param {object} account - Account definition with uid, email, properties
 * @returns {Promise<object>} Result { uid, email }
 */
async function createAccount(admin, account) {
  assertEmulator(admin, { firestore: true, auth: true });
  const userRef = admin.firestore().doc(`users/${account.uid}`);

  // A stale auth:on-delete from the wipe can land AFTER this create's on-create
  // and wipe the fresh doc, leaving no api keys. So: create, wait for the keys,
  // merge props, re-verify the keys survived, and recreate from scratch if a
  // late on-delete clobbered the doc.
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // Create Firebase Auth user - triggers auth:on-create. The deterministic
    // password is the manual-signin surface (see TEST_ACCOUNT_PASSWORD).
    await admin.auth().createUser({
      uid: account.uid,
      email: account.email,
      password: TEST_ACCOUNT_PASSWORD,
      emailVerified: true,
    }).catch(async (e) => {
      // A retry may find the Auth user already present (its doc was clobbered, not the
      // user). Delete it first so the fresh createUser re-fires a clean on-create.
      if (e.code === 'auth/uid-already-exists') {
        await admin.auth().deleteUser(account.uid).catch(() => {});
        await waitForDocGone(userRef);
        await admin.auth().createUser({
          uid: account.uid,
          email: account.email,
          password: TEST_ACCOUNT_PASSWORD,
          emailVerified: true,
        });
      } else {
        throw e;
      }
    });

    // Wait for auth:on-create to COMPLETE. Poll on the api keys themselves (the fields the
    // tests actually require), not just metadata.tag, which on its own doesn't prove the
    // doc wasn't subsequently clobbered.
    const ready = await waitForAccountReady(userRef);

    // Merge test-specific properties (roles, subscription, etc.)
    await userRef.set(account.properties, { merge: true });

    // Re-verify after the merge: a late on-delete could have struck between the poll and
    // here. If the api keys survived, the account is good. Otherwise loop and recreate.
    const finalDoc = await userRef.get();
    const data = finalDoc.data() || {};
    if (ready && data.api?.clientId && data.api?.privateKey) {
      return { uid: account.uid, email: account.email };
    }

    // Clobbered (or never completed). Tear down the Auth user so the next attempt starts
    // from a clean slate, then retry.
    if (attempt < maxAttempts) {
      await admin.auth().deleteUser(account.uid).catch(() => {});
      await waitForDocGone(userRef);
    }
  }

  // A persona that never completed means the trigger is not running: reporting it
  // created would hide a dead backend behind a green seed.
  const error = new Error(`auth:on-create never completed for ${account.email} after ${maxAttempts} attempts: the functions emulator loaded no functions, or the trigger failed (see dist/emulator.log)`);
  error.code = ON_CREATE_NEVER_COMPLETED;
  throw error;
}

/**
 * Import a FRESH auth record carrying a google.com provider so the Auth
 * emulator's Google sign-in picker lists it (the emulator refuses imports
 * over an existing uid; these accounts exist only via this import).
 * @param {object} admin - Firebase admin instance
 * @param {object} account - Definition with uid, resolved email, name
 */
async function importGoogleAccount(admin, account) {
  // Clear the uid first: the emulator refuses an import over an existing localId,
  // and the wipe never reaches these doc-less personas, so a warm emulator failed
  // the whole seed here. Deleting rather than skipping keeps the import
  // authoritative: the record that lands is always the definition.
  await admin.auth().deleteUser(account.uid).catch(() => {});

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
 * Poll until a user doc reflects a COMPLETE auth:on-create write (api keys present).
 * Returns true if it became ready within the window, false on timeout.
 */
async function waitForAccountReady(userRef) {
  const maxWait = 15000;
  const pollInterval = 500;
  let waited = 0;

  while (waited < maxWait) {
    const doc = await userRef.get();
    const data = doc.exists ? doc.data() : null;
    if (
      data?.metadata?.tag === 'auth:on-create'
      && data.api?.clientId
      && data.api?.privateKey
    ) {
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, pollInterval));
    waited += pollInterval;
  }

  return false;
}

/**
 * Poll until a user doc is gone (on-delete settled). Bounded; best-effort.
 */
async function waitForDocGone(userRef) {
  const maxWait = 10000;
  const pollInterval = 200;
  let waited = 0;

  while (waited < maxWait) {
    const doc = await userRef.get();
    if (!doc.exists) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, pollInterval));
    waited += pollInterval;
  }

  // Fallback: force-delete the lingering doc so the next create starts clean.
  await userRef.delete().catch(() => {});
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
  importGoogleAccount,
  createTestAccounts,
};
