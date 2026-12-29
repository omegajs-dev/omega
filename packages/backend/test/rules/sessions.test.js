/**
 * Test: Realtime Database Security Rules - Sessions
 * The tree holds one record per device a user is signed in on. The routes read them
 * through the Admin SDK, which bypasses rules, so `database.rules.json` is the ONLY thing
 * standing between a client and every other user's records: a signed-in user reads, makes,
 * changes and deletes a record whose `owner` is their uid, and no other.
 *
 * @see templates/database.rules.json (the file a verb's scaffold writes into a brand)
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { envPort, CLASSIC_PORTS } = require('../../dist/vendor/config/index.js');
const { describe, test } = require('@omega.js/backend/test');

// The REAL shipped ruleset, read straight from templates/, the same file the verbs'
// scaffold writes into a brand's target root. No test copy exists to drift out of sync.
const DATABASE_RULES = path.resolve(__dirname, '..', '..', 'templates', 'database.rules.json');

// Its own emulator project, so the ruleset this suite loads (and the data it clears)
// can never touch the fixture project's namespace, where the boot seed keeps the
// personas' real sessions.
const PROJECT_ID = 'demo-rtdb-sessions';

const USER = 'rtdb-rules-user';
const OTHER = 'rtdb-rules-other';
const RECORD = 'rtdb-rules-record';

// The room the sessions routes default to, and the record of a device in it
const ROOM = 'sessions/app';
const AT = `${ROOM}/${RECORD}`;

/** A device's record whose owner is this uid. */
function recordOf(owner) {
  return { owner, platform: 'macos', timestampUNIX: 1787000000 };
}

/**
 * The room on the shipped ruleset, holding `records` alone, and two clients of it.
 * @param {object} t - The case; the environment ends with it
 * @param {Object<string, object>} [records] - The records it starts with, by id
 * @returns {Promise<{ user: object, guest: object }>} The database as USER, signed in, and as a caller who is not
 */
async function open(t, records = {}) {
  const env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    database: {
      host: '127.0.0.1',
      port: envPort('database') || CLASSIC_PORTS.database,
      rules: jetpack.read(DATABASE_RULES),
    },
  });
  t.after(() => env.cleanup());

  // The namespace is shared with whatever ran before on the same emulator.
  await env.clearDatabase();

  await env.withSecurityRulesDisabled(async (context) => {
    await context.database().ref(ROOM).set(records);
  });

  return { user: env.authenticatedContext(USER).database(), guest: env.unauthenticatedContext().database() };
}

describe('Realtime Database security rules for the sessions', () => {
  test('own-uid-query-read-passes', async (t) => {
    const { user } = await open(t, { [RECORD]: recordOf(OTHER) });

    await assertSucceeds(user.ref(ROOM).orderByChild('owner').equalTo(USER).once('value'));
  });

  test('cross-uid-query-read-denied', async (t) => {
    const { user } = await open(t, { [RECORD]: recordOf(OTHER) });

    await assertFails(user.ref(ROOM).orderByChild('owner').equalTo(OTHER).once('value'));
  });

  test('query-of-another-field-for-the-own-uid-denied', async (t) => {
    const { user } = await open(t, { [RECORD]: { ...recordOf(OTHER), platform: USER } });

    await assertFails(user.ref(ROOM).orderByChild('platform').equalTo(USER).once('value'));
  });

  test('unfiltered-list-read-denied', async (t) => {
    const { user } = await open(t, { [RECORD]: recordOf(OTHER) });

    // The tree above the room, where every room would come back at once
    await assertFails(user.ref('sessions').once('value'));
    // The room with no `equalTo` filter, which would list every user's records
    await assertFails(user.ref(ROOM).once('value'));
  });

  test('point-read-of-another-users-record-denied', async (t) => {
    const { user } = await open(t, { [RECORD]: recordOf(OTHER) });

    await assertFails(user.ref(AT).once('value'));
  });

  test('write-of-another-users-record-that-keeps-its-owner-denied', async (t) => {
    const { user } = await open(t, { [RECORD]: recordOf(OTHER) });

    await assertFails(user.ref(AT).set({ ...recordOf(OTHER), platform: 'hijacked' }));
  });

  test('delete-of-another-users-record-denied-signed-in-or-not', async (t) => {
    const { user, guest } = await open(t, { [RECORD]: recordOf(OTHER) });

    await assertFails(user.ref(AT).remove());
    await assertFails(guest.ref(AT).remove());
  });

  test('takeover-of-another-users-record-denied', async (t) => {
    const { user } = await open(t, { [RECORD]: recordOf(OTHER) });

    await assertFails(user.ref(AT).set(recordOf(USER)));
  });

  test('write-over-another-users-record-with-an-empty-uid-denied-signed-in-or-not', async (t) => {
    const { user, guest } = await open(t, { [RECORD]: recordOf(OTHER) });

    await assertFails(user.ref(AT).set(recordOf('')));
    await assertFails(guest.ref(AT).set(recordOf('')));
  });

  test('create-with-an-empty-uid-denied-signed-in-or-not', async (t) => {
    const { user, guest } = await open(t);

    await assertFails(user.ref(AT).set(recordOf('')));
    await assertFails(guest.ref(AT).set(recordOf('')));
  });

  test('own-record-given-to-another-uid-or-to-nobody-denied', async (t) => {
    const { user } = await open(t, { [RECORD]: recordOf(USER) });

    await assertFails(user.ref(AT).update({ owner: OTHER }));
    await assertFails(user.ref(AT).update({ owner: '' }));
  });

  test('a-record-that-names-its-person-as-uid-alone-is-refused-and-nobodys', async (t) => {
    const { owner: uid, ...device } = recordOf(USER);
    const { user } = await open(t, { [RECORD]: { uid, ...device } });

    await assertFails(user.ref(`${ROOM}/rtdb-rules-new`).set({ uid, ...device }));
    await assertFails(user.ref(AT).once('value'));
  });

  test('another-users-record-named-by-the-callers-uid-denied', async (t) => {
    const { user } = await open(t, { [USER]: recordOf(OTHER) });

    await assertFails(user.ref(`${ROOM}/${USER}`).once('value'));
    await assertFails(user.ref(`${ROOM}/${USER}`).update({ platform: 'hijacked' }));
  });

  test('record-with-no-owner-is-nobodys', async (t) => {
    const { user, guest } = await open(t, { [RECORD]: recordOf('') });

    await assertFails(guest.ref(AT).once('value'));
    await assertFails(user.ref(AT).set(recordOf(USER)));
    await assertFails(user.ref(AT).remove());
  });

  test('own-record-create-change-read-list-and-delete-pass', async (t) => {
    const { user } = await open(t);

    await assertSucceeds(user.ref(AT).set(recordOf(USER)));
    await assertSucceeds(user.ref(AT).update({ platform: 'windows' }));
    await assertSucceeds(user.ref(AT).once('value'));
    await assertSucceeds(user.ref(ROOM).orderByChild('owner').equalTo(USER).once('value'));
    await assertSucceeds(user.ref(AT).remove());
  });
});
