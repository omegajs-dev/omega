/**
 * Test: Realtime Database Security Rules - Sessions and gatherings
 * Both trees hold one record per device a user is signed in on. The routes read them
 * through the Admin SDK, which bypasses rules, so `database.rules.json` is the ONLY thing
 * standing between a client and every other user's records: a signed-in user reads, makes,
 * changes and deletes a record that carries their own uid, and no other. The two trees
 * carry the same rules, so each case runs on both.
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

// One room of each tree: the one the sessions routes default to, and the one a sign-out clears
const ROOMS = ['sessions/app', 'gatherings/online'];

const USER = 'rtdb-rules-user';
const OTHER = 'rtdb-rules-other';
const RECORD = 'rtdb-rules-record';

/** A device's record that carries this uid. */
function recordOf(uid) {
  return { uid, platform: 'macos', timestampUNIX: 1787000000 };
}

/**
 * A room on the shipped ruleset that holds `records` alone, and two clients of it.
 * @param {object} t - The case; the environment ends with it
 * @param {string} room - The room, one of ROOMS
 * @param {Object<string, object>} [records] - The records it starts with, by id
 * @returns {Promise<{ user: object, guest: object }>} The database as USER, signed in, and as a caller who is not
 */
async function open(t, room, records = {}) {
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
    await context.database().ref(room).set(records);
  });

  return { user: env.authenticatedContext(USER).database(), guest: env.unauthenticatedContext().database() };
}

for (const room of ROOMS) {
  const at = `${room}/${RECORD}`;

  describe(`Realtime Database security rules for ${room}`, () => {
    test('own-uid-query-read-passes', async (t) => {
      const { user } = await open(t, room, { [RECORD]: recordOf(OTHER) });

      await assertSucceeds(user.ref(room).orderByChild('uid').equalTo(USER).once('value'));
    });

    test('cross-uid-query-read-denied', async (t) => {
      const { user } = await open(t, room, { [RECORD]: recordOf(OTHER) });

      await assertFails(user.ref(room).orderByChild('uid').equalTo(OTHER).once('value'));
    });

    test('query-of-another-field-for-the-own-uid-denied', async (t) => {
      const { user } = await open(t, room, { [RECORD]: { ...recordOf(OTHER), platform: USER } });

      await assertFails(user.ref(room).orderByChild('platform').equalTo(USER).once('value'));
    });

    test('unfiltered-list-read-denied', async (t) => {
      const { user } = await open(t, room, { [RECORD]: recordOf(OTHER) });

      // The tree above the room, where every room would come back at once
      await assertFails(user.ref(room.split('/')[0]).once('value'));
      // The room with no `equalTo` filter, which would list every user's records
      await assertFails(user.ref(room).once('value'));
    });

    test('point-read-of-another-users-record-denied', async (t) => {
      const { user } = await open(t, room, { [RECORD]: recordOf(OTHER) });

      await assertFails(user.ref(at).once('value'));
    });

    test('write-of-another-users-record-that-keeps-its-owner-denied', async (t) => {
      const { user } = await open(t, room, { [RECORD]: recordOf(OTHER) });

      await assertFails(user.ref(at).set({ ...recordOf(OTHER), platform: 'hijacked' }));
    });

    test('delete-of-another-users-record-denied-signed-in-or-not', async (t) => {
      const { user, guest } = await open(t, room, { [RECORD]: recordOf(OTHER) });

      await assertFails(user.ref(at).remove());
      await assertFails(guest.ref(at).remove());
    });

    test('takeover-of-another-users-record-denied', async (t) => {
      const { user } = await open(t, room, { [RECORD]: recordOf(OTHER) });

      await assertFails(user.ref(at).set(recordOf(USER)));
    });

    test('write-over-another-users-record-with-an-empty-uid-denied-signed-in-or-not', async (t) => {
      const { user, guest } = await open(t, room, { [RECORD]: recordOf(OTHER) });

      await assertFails(user.ref(at).set(recordOf('')));
      await assertFails(guest.ref(at).set(recordOf('')));
    });

    test('create-with-an-empty-uid-denied-signed-in-or-not', async (t) => {
      const { user, guest } = await open(t, room);

      await assertFails(user.ref(at).set(recordOf('')));
      await assertFails(guest.ref(at).set(recordOf('')));
    });

    test('own-record-given-to-another-uid-or-to-nobody-denied', async (t) => {
      const { user } = await open(t, room, { [RECORD]: recordOf(USER) });

      await assertFails(user.ref(at).update({ uid: OTHER }));
      await assertFails(user.ref(at).update({ uid: '' }));
    });

    test('another-users-record-named-by-the-callers-uid-denied', async (t) => {
      const { user } = await open(t, room, { [USER]: recordOf(OTHER) });

      await assertFails(user.ref(`${room}/${USER}`).once('value'));
      await assertFails(user.ref(`${room}/${USER}`).update({ platform: 'hijacked' }));
    });

    test('record-with-no-owner-is-nobodys', async (t) => {
      const { user, guest } = await open(t, room, { [RECORD]: recordOf('') });

      await assertFails(guest.ref(at).once('value'));
      await assertFails(user.ref(at).set(recordOf(USER)));
      await assertFails(user.ref(at).remove());
    });

    test('own-record-create-change-read-list-and-delete-pass', async (t) => {
      const { user } = await open(t, room);

      await assertSucceeds(user.ref(at).set(recordOf(USER)));
      await assertSucceeds(user.ref(at).update({ platform: 'windows' }));
      await assertSucceeds(user.ref(at).once('value'));
      await assertSucceeds(user.ref(room).orderByChild('uid').equalTo(USER).once('value'));
      await assertSucceeds(user.ref(at).remove());
    });
  });
}
