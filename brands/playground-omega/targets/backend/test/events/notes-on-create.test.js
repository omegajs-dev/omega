/**
 * The notes/on-create event (src/events/notes/on-create.js): the handler run
 * through the real dispatcher (omega.events.run), and the deployed trigger
 * (notesOnCreate in src/index.js) running it on a real Firestore write.
 *
 * The counter lives on the owner's own user document (`users/{owner}.notes`).
 * Owners here are fabricated uids with a bare user document and no account
 * behind it, so no persona's counter moves.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

const DIRECT_OWNER = '_test-notes-event-direct';
const TRIGGER_OWNER = '_test-notes-event-trigger';

// How long the deployed trigger gets to count a write.
const TRIGGER_MS = 20000;

// The snapshot the Firestore trigger hands the handler, for a note that is
// never written: the dispatcher path alone runs, and no trigger fires beside it
function noteSnapshot(id, note) {
  return { id, data: () => note };
}

// A real owner always has a user document before their first note
async function seedOwner(firestore, uid) {
  await firestore.set(`users/${uid}`, { auth: { uid } });
}

describe('Notes: the on-create event counts each new note for its owner', () => {
  test('the-handler-bumps-the-owners-counter', async () => {
    const { omega, firestore } = await emulator();
    await seedOwner(firestore, DIRECT_OWNER);

    for (const id of ['direct-1', 'direct-2']) {
      await omega.events.run('notes/on-create', {
        snapshot: noteSnapshot(id, { id, owner: DIRECT_OWNER, text: 'Counted' }),
        context: { params: { id } },
      });
    }

    const user = await firestore.get(`users/${DIRECT_OWNER}`);

    assert.strictEqual(user.notes?.created, 2, 'one count per note, on the owner\'s own user document');
    assert.strictEqual(await firestore.exists(`notes-stats/${DIRECT_OWNER}`), false, 'no sibling stats doc is written');
  });

  test('a-note-without-an-owner-fails-loudly', async () => {
    const { omega } = await emulator();

    await assert.rejects(omega.events.run('notes/on-create', {
      snapshot: noteSnapshot('ownerless', { id: 'ownerless', text: 'Nobody' }),
      context: { params: { id: 'ownerless' } },
    }), /has no owner/, 'an ownerless note rejects instead of counting nowhere, and says why');
  });

  test('the-deployed-trigger-runs-the-handler', async (t) => {
    const { firestore } = await emulator();
    await seedOwner(firestore, TRIGGER_OWNER);

    await firestore.set('notes/trigger-1', {
      id: 'trigger-1',
      owner: TRIGGER_OWNER,
      text: 'Written straight to Firestore',
      metadata: { created: { timestamp: new Date().toISOString(), timestampUNIX: Math.round(Date.now() / 1000) } },
    });

    await t.waitFor(async () => {
      const doc = await firestore.get(`users/${TRIGGER_OWNER}`);
      assert.strictEqual(doc?.notes?.created, 1, 'the notesOnCreate trigger counted the write');
    }, { timeout: TRIGGER_MS, interval: 500 });

    assert.strictEqual(await firestore.exists(`notes-stats/${TRIGGER_OWNER}`), false, 'no sibling stats doc is written');
  });
});
