/**
 * A persona's active sessions: the other devices it is signed in on, which live
 * in the Realtime Database rather than on the user doc, built from the persona's
 * own profile and seeded beside it.
 */

const { envPort } = require('@omega.js/config');
const { emulatorDatabaseUrl } = require('./emulator-database.js');
const { assertEmulator } = require('./emulator-admin.js');
const { getHoursAgo } = require('./persona-dates.js');
const { PROFILE_LOCALES, PROFILE_CLIENTS, hashIndex, pick } = require('./persona-profile.js');
const { getAccountTable } = require('./account-table.js');

/**
 * The devices a persona is signed in on besides the browser in front of you, by
 * persona key → how many. Two personas carry them: the ones the palette
 * offers as an ordinary customer, which is who QA opens the security panel as.
 */
const PERSONA_SESSIONS = {
  'premium-active': 3,
  basic: 2,
};

/** How long ago each of those devices last checked in. */
const SESSION_HOURS_AGO = [1, 20, 73];

/**
 * The Realtime Database path a brand's own app records itself at while somebody is
 * signed in. `app` is the session id both sessions routes default to (schemas/user/sessions/get.js), so
 * it is the one the account page's security panel reads.
 */
const SESSION_PATH = 'sessions/app';

/**
 * The active-session records a persona's other devices leave: the shape
 * `routes/user/sessions` queries (`owner`, for `orderByChild('owner')`) and the
 * security panel renders (`platform`, `ip`, the check-in stamp). The devices are
 * drawn from the client pool starting AFTER the one the persona signed up on, so
 * they are different machines, and the IPs sit in the persona's own locale block.
 *
 * @param {string} key - The persona key
 * @param {object} accounts - Every account definition, keyed
 * @returns {object|null} Session id → record, or null for a persona signed in nowhere else
 */
function buildSessionFixtures(key, accounts) {
  const count = PERSONA_SESSIONS[key];

  if (!count) {
    return null;
  }

  const account = accounts[key];

  if (!account) {
    throw new Error(`No seeded persona named ${key}: there are no session fixtures to seed`);
  }

  const locale = pick(PROFILE_LOCALES, key, 'locale');
  const signupClient = PROFILE_CLIENTS.indexOf(pick(PROFILE_CLIENTS, key, 'client'));
  const sessions = {};

  for (let index = 0; index < count; index++) {
    const client = PROFILE_CLIENTS[(signupClient + 1 + index) % PROFILE_CLIENTS.length];
    const at = getHoursAgo(SESSION_HOURS_AGO[index % SESSION_HOURS_AGO.length]);

    sessions[`_test-session-${key}-${index + 1}`] = {
      owner: account.uid,
      platform: client.platform,
      ip: `${locale.ipBlock}.${1 + hashIndex(`${key}#session${index}`, 250)}`,
      timestamp: at.timestamp,
      timestampUNIX: at.timestampUNIX,
    };
  }

  return sessions;
}

/**
 * The emulator's Realtime Database, reached the way the Functions runtime
 * reaches it: the URL the admin app carries (runner-host.js gives the seeder's
 * the emulator's own), else the one firebase-tools hands the runtime,
 * rebuilt by emulatorDatabaseUrl, since a write to any OTHER namespace is
 * invisible to the route that reads it.
 * @param {object} admin - Firebase admin instance (pointed at the emulator)
 * @returns {object|null} The database, or null when nothing names an emulator to write to
 */
function sessionsDatabase(admin) {
  let options = {};
  try {
    options = admin.app().options || {};
  } catch (e) {
    options = {}; // No admin, or no default app.
  }

  // A process firebase-tools configured itself (the Functions runtime the reset
  // route runs in) already holds the right URL: take it rather than rebuild it.
  if (options.databaseURL) {
    return admin.database();
  }

  const projectId = options.projectId || process.env.GCLOUD_PROJECT || null;

  if (!projectId) {
    return null;
  }

  return admin.app().database(emulatorDatabaseUrl(projectId, envPort('database')));
}

/**
 * Seed one persona's active sessions, which account creation never writes:
 * without them the account page's security panel shows the browser in front of
 * you and nothing else. The ids are derived from the persona key, so re-seeding
 * REPLACES the same records rather than piling up a new set on every boot.
 *
 * @param {object} admin - Firebase admin instance (pointed at the emulator)
 * @param {string} key - Account key in TEST_ACCOUNTS (e.g. 'premium-active')
 * @param {object} [extraAccounts] - Project-defined accounts from test/_init.js
 * @returns {Promise<string[]|null>} The session ids seeded, or null when the persona has none
 */
async function seedSessionFixture(admin, key, extraAccounts) {
  const all = getAccountTable(extraAccounts);
  const sessions = buildSessionFixtures(key, all);

  if (!sessions) {
    return null;
  }

  const database = sessionsDatabase(admin);

  if (!database) {
    return null;
  }

  // Seeded sessions are test data: the database must be the emulator's
  assertEmulator(admin, { database });
  await Promise.all(
    Object.entries(sessions).map(([id, session]) => database.ref(`${SESSION_PATH}/${id}`).set(session)),
  );

  return Object.keys(sessions);
}

/**
 * Seed EVERY persona's active sessions: the boot-seed counterpart of the
 * per-persona reset (routes/test/reset-account), exactly like the order
 * fixtures beside it.
 *
 * @param {object} admin - Firebase admin instance (pointed at the emulator)
 * @param {object} [extraAccounts] - Project-defined accounts from test/_init.js
 * @returns {Promise<string[]>} The session ids seeded
 */
async function seedSessionFixtures(admin, extraAccounts) {
  const all = getAccountTable(extraAccounts);
  const seeded = await Promise.all(
    Object.keys(all).map((key) => seedSessionFixture(admin, key, extraAccounts)),
  );

  return seeded.filter(Boolean).flat();
}

module.exports = {
  SESSION_PATH,
  buildSessionFixtures,
  seedSessionFixture,
  seedSessionFixtures,
};
