/**
 * The notes of a person who asks for their data, or deletes their account. No setting of this
 * brand names the notes: omega finds them by their `owner`, for the download and for the
 * deletion alike, over the real HTTP surface and the deployed triggers.
 *
 * Each case makes a person of its own, so no persona loses a note.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { stamp } = require('@omega.js/client/modules/stamp.js');

const WAIT = { timeout: SPAWN_TIMEOUT, interval: 200 };

/** A person with two notes: the welcome note the on-create hook seeds, and one of their own. */
async function personWithNotes(t, name) {
  const { omega, http, firestore } = await emulator();
  const { uid, doc } = await omega.createAccount({ kind: 'person', email: `${name}@example.com`, password: 'a-long-password' });
  const signedIn = http.withPrivateKey(doc.api.privateKey);
  assertSuccess(await signedIn.post('notes', { text: 'A note of their own' }), 'they write a note');

  const notes = async () => (await firestore.collection('notes').where('owner', '==', uid).get()).docs.map((note) => note.data().text).sort();
  // The trigger of a new note counts it on the record: a count that came later would write that anew
  await t.waitFor(async () => assert.strictEqual((await firestore.get(`users/${uid}`)).notes?.created, 2, 'both notes are counted'), WAIT);

  return { uid, signedIn, notes, firestore, http };
}

describe('Notes: what a person takes along, and what goes with them', () => {
  test('the-download-of-their-data-holds-both-notes', async (t) => {
    const { jobs } = await emulator();
    const { uid, signedIn, firestore } = await personWithNotes(t, '_test.notes-download');
    const requestId = '_test-notes-download';
    const now = stamp();
    await firestore.set(`data-requests/${requestId}`, {
      owner: uid, status: 'pending', reason: '', downloads: 0, file: null, metadata: { created: now, updated: now, completed: { timestamp: null, timestampUNIX: 0 } },
    });

    // What the nightly job starts once the request is 14 days old
    const { status, error } = await jobs.run('data-copy', { requestId }, { uid });
    assert.deepStrictEqual({ status, error }, { status: 'completed', error: null }, 'their copy is made');
    const response = await signedIn.get('omega/user/data-request/download', {});

    assertSuccess(response, 'the link to it comes');
    const { notes } = await (await fetch(response.data.url)).json();
    assert.deepStrictEqual(notes.map(({ text }) => text).sort(), ['A note of their own', 'Welcome to the playground']);
  });

  test('a-deleted-account-leaves-no-note', async (t) => {
    const { uid, notes, firestore, http } = await personWithNotes(t, '_test.notes-deletion');
    assert.strictEqual((await notes()).length, 2, 'the premise');

    // Their own request waits, so an admin ends the account, which goes at once
    assertSuccess(await http.as('admin').delete('omega/user', { uid }), 'an admin deletes their account');

    await t.waitFor(async () => assert.deepStrictEqual([await notes(), await firestore.exists(`users/${uid}`)], [[], false], 'their notes and their record are gone'), WAIT);
  });
});
