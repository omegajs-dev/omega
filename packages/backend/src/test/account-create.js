/**
 * Creating the seed's accounts on the emulator, each the way a real one is made: the
 * backend's own `createAccount`, then, for a persona who signed up, the browser's request
 * with the ticks and the job of the slow work, its mails left out. Beside them the
 * import-only Google picker personas, and the api keys a test signs in with, read back once
 * they exist.
 */

const crypto = require('node:crypto');
const { mapLimited } = require('@omega.js/devkit/map-limited');
const { envPort, CLASSIC_PORTS } = require('@omega.js/config');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { createAccount: makeAccount } = require('../omega/libraries/create-account.js');
const { DELETIONS, endDeletion } = require('../omega/libraries/person/deletion-job.js');
const { ensureUserDoc, SIGNUP_JOBS } = require('../omega/libraries/user-doc.js');
const { signupJob } = require('../omega/libraries/signup/job.js');
const { MAILS } = require('../omega/libraries/signup/mails.js');
const HttpClient = require('./utils/http-client.js');
const { assertEmulator } = require('./emulator-admin.js');
const { getAccountDefinitions, getGoogleDefinitions } = require('./account-table.js');

// Deterministic password for EVERY seeded persona: boot the emulators, open an
// emulator-connected dev site, and sign in as any persona with email + this
// password. Personas only ever exist in the emulator (seeding wipes + recreates
// them), so a fixed password is safe.
const TEST_ACCOUNT_PASSWORD = 'omega-test-password';

// The most accounts in the making at once. The functions emulator spawns one
// runtime worker per event in flight and never caps the pool, so the runner's
// memory bounds how many it can hold: each account waits for its own events.
const SEED_CONCURRENCY = 4;

// How long an account's events get together. The functions emulator gives a cold
// worker 30s to load its code, and the event still has to run after that.
const TRIGGER_LIMIT_MS = 60000;

// How long recreateAccount's waits get together. Its caller is a request, and
// the hosting emulator ends one at 60s, before a later error could be answered.
const RECREATE_LIMIT_MS = 50000;

// How the uid of the seed's throwaway account begins. A brand's own trigger can still write
// about it after the wipe, so the record check leaves out what stands under such an id
const SEED_MARKER = '_test-seed-ready-';

const ON_CREATE_NEVER_COMPLETED = 'seed/on-create-never-completed';
const SIGNUP_NEVER_COMPLETED = 'seed/signup-never-completed';

// What a persona ticked: the terms, and never the marketing box, so none joins a real list
const SIGNUP_TICKS = {
  source: 'signup',
  legal: { granted: true, text: 'I agree to the Terms of Service and Privacy Policy.' },
  marketing: { granted: false, text: 'I agree to receive product updates, newsletters, and other marketing communications.' },
};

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
 * The Context the backend's own code runs with here, on the instance this process booted
 * (runner-host.js, or the functions runtime). Its plain lines would bury the seed's own.
 */
function seedContext() {
  // Heavy, and the CLI loads this file for verbs that seed nothing
  const omega = require('../omega/index.js');
  const Context = require('../omega/context.js');

  return Object.assign(new Context(omega, {}, { functionName: 'seed' }), { log: () => {} });
}

/**
 * Create a single test account: the backend's own call, the sign-up of a persona who
 * went through one, then the test properties merged over the record. One try, and no
 * delete: a delete's auth:on-delete runs late and says goodbye for the newer account.
 * Assumes deleteTestUsers() was called first to ensure clean state
 * @param {object} admin - Firebase admin instance
 * @param {object} account - Account definition with uid, email, kind, signsUp, properties
 * @param {number} [limit] - How long the account's events get together, in ms
 * @returns {Promise<object>} Result { uid, email }
 */
async function createAccount(admin, account, limit = TRIGGER_LIMIT_MS) {
  assertEmulator(admin, { firestore: true, auth: true });
  let left = limit;

  const { doc } = await makeAccount({
    ctx: seedContext(),
    admin,
    // The created event writes its record first here, so no more than the pool's are in flight
    beforeRecord: async () => { left = await onCreateWrites(admin, account, limit); },
  }, {
    kind: account.kind,
    uid: account.uid,
    email: account.email,
    // The deterministic password is the manual-signin surface (see TEST_ACCOUNT_PASSWORD).
    password: TEST_ACCOUNT_PASSWORD,
    emailVerified: true,
  });

  if (account.signsUp) {
    await signUp(admin, account, doc.api.privateKey, left);
  }

  // Merge test-specific properties (roles, subscription, etc.)
  await admin.firestore().doc(`users/${account.uid}`).set(account.properties, { merge: true });

  return { uid: account.uid, email: account.email };
}

/**
 * Wait until auth:on-create has written an account's record. The api keys are the fields
 * the tests require, so a doc without them is no finished on-create.
 * @returns {Promise<number>} What is left of `limit`, in ms
 * @throws {Error} When the trigger is not running: a green seed would hide a dead backend
 */
async function onCreateWrites(admin, account, limit) {
  const left = await docReaches(
    admin.firestore().doc(`users/${account.uid}`),
    (data) => data?.metadata?.tag === 'auth:on-create' && data.api?.clientId && data.api?.privateKey,
    limit,
  );

  if (left === 0) {
    throw errorWithCode(`auth:on-create never completed for ${account.email} within ${Math.round(limit / 1000)}s: the functions emulator loaded no functions, or the trigger failed (see dist/emulator.log)`, ON_CREATE_NEVER_COMPLETED);
  }

  return left;
}

/**
 * What the persona's own browser does after a sign-up, sent as themselves: the one request,
 * with the ticks, where they are and whose link brought them. Then the job of its slow work
 * runs and is waited for, so its marks are there before anything reads the account.
 */
async function signUp(admin, account, privateKey, limit) {
  const { personal, activity, attribution } = account.properties;
  const jobRef = admin.firestore().doc(`${SIGNUP_JOBS}/${account.uid}`);
  const started = Date.now();

  // The job stands before the request, which then makes none, with its mails marked as sent: no
  // persona's mail goes out or waits in the queue, whatever mode the run is in. `processing`
  // holds it until the record is finished
  await jobRef.set({
    ...signupJob(account.uid, seedContext().metadata({ tag: 'user/activity' }), { done: MAILS.map(({ id }) => id) }),
    status: 'processing',
  });

  // The name and the company first: the job then has nothing to guess, and asks no AI
  await admin.firestore().doc(`users/${account.uid}`).set({ personal }, { merge: true });

  // Hosting's own port, plain http: the front with a local certificate is a browser's
  const apiUrl = `http://localhost:${envPort('hosting') || CLASSIC_PORTS.hosting}`;
  const response = await new HttpClient({ apiUrl, timeout: limit }).withPrivateKey(privateKey).post('omega/user/activity', {
    consent: SIGNUP_TICKS,
    context: activity,
    attribution: attribution || {},
  });

  if (!response.success || response.data.agreed !== true) {
    throw new Error(`The sign-up request of ${account.email} did not go through: ${response.status} ${response.error || JSON.stringify(response.data)}`);
  }

  await jobRef.update({ status: 'pending' });

  let job;
  const left = await docReaches(jobRef, (data) => {
    job = data;
    return ['completed', 'failed'].includes(data?.status);
  }, Math.max(1, limit - (Date.now() - started)));

  if (left === 0) {
    throw errorWithCode(`The sign-up job of ${account.email} never completed within ${Math.round(limit / 1000)}s: the last seen is ${job ? `"${job.status}"` : 'no job'} (see dist/emulator.log)`, SIGNUP_NEVER_COMPLETED);
  }
  if (job.status === 'failed') {
    throw new Error(`The sign-up job of ${account.email} failed: ${job.error}`);
  }
}

/**
 * Put one existing account back to its definition, for `POST /test/reset-account`:
 * delete it, wait for the deletion's job to take all that is its own, and create it again.
 * The record goes first, and the job has looked once last of all, so one that has not at the
 * limit throws: it would take what the new account stores. Its second look is not waited for.
 * @param {object} admin - Firebase admin instance
 * @param {object} account - Account definition with uid, email, kind, signsUp, properties
 * @returns {Promise<object>} Result { uid, email }
 */
async function recreateAccount(admin, account) {
  assertEmulator(admin, { firestore: true, auth: true });

  // A reset that gave up waiting has deleted the user already: its deletion is still the one to wait for.
  await admin.auth().deleteUser(account.uid).catch((error) => {
    if (error.code !== 'auth/user-not-found') throw error;
  });

  const record = admin.firestore().doc(`users/${account.uid}`);
  const job = admin.firestore().doc(`${DELETIONS}/${account.uid}`);
  const gone = await docReaches(record, (data) => data === undefined, RECREATE_LIMIT_MS);
  const left = gone && await docReaches(job, (data) => data === undefined || data.looked, gone);

  if (left === 0) {
    throw new Error(`The deletion of ${account.uid} never ended within ${RECREATE_LIMIT_MS / 1000}s: ${gone ? `${job.path} has not looked` : `${record.path} is still there`} (see dist/emulator.log)`);
  }

  await endDeletion({ admin, uid: account.uid });

  return createAccount(admin, account, left);
}

/**
 * Prove the auth functions answer: create one throwaway account and wait for
 * its record. The wipe that follows clears it with the rest.
 * @param {object} admin - Firebase admin instance
 * @throws {Error} The same ON_CREATE_NEVER_COMPLETED a persona's dead trigger throws.
 */
async function waitForAuthTriggers(admin) {
  assertEmulator(admin, { firestore: true, auth: true });

  const id = crypto.randomBytes(4).toString('hex');
  const account = { uid: `${SEED_MARKER}${id}`, email: `_test.seed-ready-${id}@example.com` };

  await admin.auth().createUser({ ...account, password: TEST_ACCOUNT_PASSWORD, emailVerified: true });
  await onCreateWrites(admin, account, TRIGGER_LIMIT_MS);
}

/**
 * Import a FRESH auth record carrying a google.com provider so the Auth
 * emulator's Google sign-in picker lists it (the emulator refuses imports
 * over an existing uid, so the wipe's bulk clear comes first; these accounts
 * exist only via this import), then sign it up like every other persona.
 * @param {object} admin - Firebase admin instance
 * @param {object} account - Definition with uid, resolved email, name, properties
 */
async function importGoogleAccount(admin, account) {
  const result = await admin.auth().importUsers([{
    uid: account.uid,
    email: account.email,
    emailVerified: true,
    displayName: account.name,
    providerData: [{
      uid: `google-${account.uid}`,
      providerId: 'google.com',
      email: account.email,
      displayName: account.name,
    }],
  }]);

  if (result.failureCount > 0) {
    throw new Error(`importUsers (google provider): ${result.errors[0]?.error?.message || 'failed'}`);
  }

  // An import tells no created event, so the record is made here, as `createAccount` makes it
  const { doc } = await ensureUserDoc({ ctx: seedContext(), admin, uid: account.uid, kind: account.kind, tag: 'account:create' });

  await signUp(admin, account, doc.api.privateKey, TRIGGER_LIMIT_MS);
  await admin.firestore().doc(`users/${account.uid}`).set(account.properties, { merge: true });
}

/**
 * Poll a doc until a trigger has left it as `reached` wants it.
 * @param {object} ref - The doc
 * @param {function(object|undefined): *} reached - Reads the doc's data, undefined when it is gone
 * @param {number} limit - How long it gets, in ms
 * @returns {Promise<number>} What is left of `limit` once the doc got there, 0 when it never did
 */
async function docReaches(ref, reached, limit) {
  const pollInterval = 200;
  let left = limit;

  while (left > 0) {
    const start = Date.now();
    if (reached((await ref.get()).data())) {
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

  const makeAll = (accounts, make) => mapLimited(accounts, SEED_CONCURRENCY, async (account) => {
    const { id, uid, email } = account;
    try {
      await make(admin, account);
      results.created.push({ id, uid, email });
    } catch (error) {
      // The first dead trigger aborts the seed; a second persona only repeats its window.
      if ([ON_CREATE_NEVER_COMPLETED, SIGNUP_NEVER_COMPLETED].includes(error.code)) {
        throw error;
      }
      results.failed.push({ id, uid, email, error: error.message });
    }
  });

  await makeAll(Object.entries(definitions).map(([key, account]) => ({ ...account, id: key })), createAccount);

  // Google picker personas: import-only (fresh uids; see GOOGLE_ACCOUNTS)
  await makeAll(Object.values(getGoogleDefinitions(domain)), importGoogleAccount);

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
  SEED_MARKER,
  ON_CREATE_NEVER_COMPLETED,
  SIGNUP_NEVER_COMPLETED,
  fetchPrivateKeys,
  createAccount,
  recreateAccount,
  waitForAuthTriggers,
  importGoogleAccount,
  createTestAccounts,
};
