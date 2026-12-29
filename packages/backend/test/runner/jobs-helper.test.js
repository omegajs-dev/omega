/**
 * Test: `jobs.run()` of `emulator()`, which runs one background job for a brand's suite: in the
 * suite's own process, so what the suite puts in a cloud's place counts for the job too, and once,
 * since the emulator's own trigger leaves the document alone.
 *
 * The run's own instance and stack, its jobs' folder a tree of this file's process.
 */
const assert = require('node:assert/strict');
const { describe, test, before, emulator, happensWithin, writeTree } = require('@omega.js/backend/test');
const { jobFile } = require('../lib/_jobs-lane.js');

// The start of a trigger's own run, had it answered the document
const briefly = { timeout: 1000, interval: 100 };

describe('the jobs of emulator()', () => {
  const runs = [];

  before(async () => {
    const { omega } = await emulator();
    omega.cwd = writeTree(Object.fromEntries(['essay', 'count', 'refused'].map((name) => [`jobs/${name}.js`, jobFile(name)])), 'omega-jobs-helper-');
    omega.work = {
      essay: async ({ data, user, progress }) => {
        runs.push({ uid: user.uid, data });
        progress('An essay about');

        return `An essay about ${data.topic}`;
      },
      count: async ({ data }) => ({ had: data.table }),
      refused: async ({ ctx }) => { throw ctx.report('Pick another topic', { code: 400 }); },
    };
  });

  test('run one for a person, once and in this process, and answer what a page gets at its end', async (t) => {
    const { jobs, accounts, firestore } = await emulator();
    const { uid } = accounts.basic;

    const { id, ...seen } = await jobs.run('essay', { topic: 'Bees' }, { uid });

    assert.deepStrictEqual(seen, { status: 'completed', progress: 'An essay about', result: 'An essay about Bees', error: null });
    assert.deepStrictEqual(runs, [{ uid, data: { topic: 'Bees' } }]);
    const { owner, status } = await firestore.get(`background-jobs/${id}`);
    assert.deepStrictEqual({ owner, status }, { owner: uid, status: 'completed' });
    const isChanged = await happensWithin(t, async () => assert.notStrictEqual((await firestore.get(`background-jobs/${id}`)).status, 'completed'), briefly);
    assert.strictEqual(isChanged, false, 'the trigger of the stack leaves it alone');
  });

  test('hand a table to the file and back as it was', async () => {
    const { jobs, accounts } = await emulator();
    const table = [['Bees', 3], ['Ants', 4]];

    const { status, result } = await jobs.run('count', { table }, { uid: accounts.basic.uid });

    assert.deepStrictEqual({ status, result }, { status: 'completed', result: { had: table } });
  });

  test('answer the failure of one whose file throws, with its sentence', async () => {
    const { jobs, accounts } = await emulator();

    const { id, ...seen } = await jobs.run('refused', {}, { uid: accounts.basic.uid });

    assert.deepStrictEqual(seen, { status: 'failed', progress: null, result: null, error: 'Pick another topic' });
  });
});
