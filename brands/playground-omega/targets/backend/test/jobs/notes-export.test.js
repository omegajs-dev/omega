/**
 * The background job of the Notes page's "Export" (src/jobs/notes-export.js), end to end over the
 * emulator: started through omega's own route as the page does, run by the deployed trigger, and
 * counted as one of the person's exports.
 *
 * The suite writes notes, so it runs as a persona of its own that test/_init.js declares (`export-owner`).
 */
const assert = require('node:assert/strict');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { describe, test, emulator, assertSuccess, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

const TEXTS = ['Buy milk', 'Call the plumber about the kitchen tap', 'Water the plants'];

describe('Notes: the export of all of a person\'s notes', () => {
  test('the-job-ends-with-the-text-of-every-note-and-counts-one-export', async (t) => {
    const { http, firestore, accounts } = await emulator();
    const { uid } = accounts['export-owner'];
    const notesOf = async () => (await firestore.collection('notes').where('owner', '==', uid).get()).docs;
    // The on-create auth hook gives each new account a note, on its own schedule
    const [welcome] = await t.waitFor(async () => {
      const docs = await notesOf();
      assert.ok(docs.length > 0, 'the welcome note is there');
      return docs;
    }, { timeout: SPAWN_TIMEOUT, interval: 500 });
    await welcome.ref.delete();
    await Promise.all(TEXTS.map((text, at) => firestore.set(`notes/export-${at}`, { id: `export-${at}`, owner: uid, text, metadata: { created: stamp(stamp().timestampUNIX - at) } })));

    const response = await http.as('export-owner').post('omega/background-jobs', { name: 'notes-export', data: {} });

    assertSuccess(response, 'the page\'s request starts the job');
    const ended = await t.waitFor(async () => {
      const job = await firestore.get(`background-jobs/${response.data.job}`);
      assert.ok(['completed', 'failed'].includes(job.status), `the job is ${job.status}`);
      return job;
    }, { timeout: SPAWN_TIMEOUT, interval: 500 });
    assert.deepStrictEqual([ended.status, ended.error, ended.owner], ['completed', null, uid]);
    // A job's document holds its result as JSON
    const text = JSON.parse(ended.result);
    assert.deepStrictEqual(TEXTS.filter((note) => !text.includes(note)), [], `the text holds every note: ${text}`);
    assert.strictEqual((await firestore.get(`users/${uid}`)).usage.exports.monthly, 1);
  });
});
