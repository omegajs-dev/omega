/**
 * The daily prune job (src/hooks/cron/daily/prune-notes.js), run the way the
 * cron runner runs it: the staged module, called with the real omega and ctx.
 *
 * Run (from this target): npx omega test test/hooks/prune-notes.test.js
 */
const path = require('path');
const assert = require('node:assert/strict');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { describe, test, emulator, steps } = require('@omega.js/backend/test');

const OWNER = '_test-notes-prune';
const DAY = 24 * 60 * 60;

function note(id, ageDays) {
  return {
    id,
    owner: OWNER,
    text: `${ageDays} days old`,
    metadata: { created: stamp(stamp().timestampUNIX - (ageDays * DAY)) },
  };
}

describe('Notes: the daily job prunes notes older than 30 days', () => {
  const step = steps();

  test('old-notes-go-and-recent-notes-stay', step(async () => {
    const { firestore, omega, ctx } = await emulator();
    // The trigger of a new note counts it on its owner's record
    await firestore.set(`users/${OWNER}`, { owner: OWNER, auth: { uid: OWNER } });
    await firestore.set('notes/prune-old', note('prune-old', 31));
    await firestore.set('notes/prune-recent', note('prune-recent', 29));

    // The runner reads the STAGED job's default export off omega.cwd, and so does this
    const job = require(path.join(omega.cwd, 'hooks', 'cron', 'daily', 'prune-notes.js')).default;
    const result = await job({ ctx, omega, context: {} });

    assert.ok(result.pruned >= 1, 'the job reports what it deleted');
    assert.strictEqual(await firestore.exists('notes/prune-old'), false, 'a 31-day-old note is pruned');
    const recentKept = await firestore.exists('notes/prune-recent');
    assert.ok(recentKept, 'a 29-day-old note is kept');
  }));
});
