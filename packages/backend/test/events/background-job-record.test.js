/**
 * Test: what a brand's own record hears of its background job, and what the log does not.
 * `store` writes the record at the start and the file's `failed` at a bad end, each in the very
 * transaction of omega's own write: so the two are there together or not at all, and a page
 * that hears of a failure finds the record right. No line holds a word of a job.
 *
 * Each case is a real instance over a project of its own on the emulator (_jobs-lane.js), and
 * two documents of one transaction are told by Firestore's own time of their write.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { FieldValue } = require('firebase-admin/firestore');
const { jobsLane, jobFile, jobDoc, usedTimes, personOf, MINUTE } = require('../lib/_jobs-lane.js');
const { failWrites, meetAtReads } = require('../lib/_firestore-faults.js');
const { recordLines, assertNoneHolds } = require('../lib/_request-lines.js');

const wait = { timeout: SPAWN_TIMEOUT };
const TOPIC = { topic: 'Bees' };
const CHAT = { 'chats/c1': { title: 'Bees', job: null, failures: 0 } };
const CLOCK = ['setTimeout', 'setInterval', 'Date'];

const TOO_LONG = 'This took too long and was stopped. Please try again.';
const CUT_OFF = 'This was cut off twice and was stopped. Please try again.';

/** A lane holding a chat, whose job empties the chat at a bad end and keeps what it was handed. */
async function withChat(t, essay, options = {}) {
  const heard = [];
  const lane = await jobsLane(t, {
    docs: CHAT,
    files: { 'jobs/essay.js': jobFile('essay', { failed: true }) },
    work: {
      essay,
      failed: async ({ omega, user, data, job, transaction }) => {
        heard.push({ uid: user.uid, data, id: job.id, error: job.error });
        transaction.update(omega.firebase.admin.firestore().doc('chats/c1'), { job: null, failures: FieldValue.increment(1) });
      },
    },
    ...options,
  });
  const chat = lane.admin.firestore().doc('chats/c1');

  return {
    ...lane,
    heard,
    chat,
    /** Ada starts the job of the chat, the two stored together. */
    ask: () => lane.start('essay', TOPIC, { feature: 'essays', store: (transaction, id) => { transaction.update(chat, { job: id }); } }),
    /** The state a page hears first of a job that failed, with the time of its write. */
    async whenFailed(id) {
      const states = [];
      const stop = lane.admin.firestore().doc(`background-jobs/${id}`).onSnapshot((snapshot) => states.push({ status: snapshot.data()?.status, at: snapshot.updateTime }));
      t.after(stop);
      await t.waitFor(() => assert.ok(states.length > 0), wait);

      return async () => {
        await t.waitFor(() => assert.ok(states.some(({ status }) => status === 'failed')), wait);

        return states.find(({ status }) => status === 'failed');
      };
    },
  };
}

describe('the record a job is started with', () => {
  test('and the job are written in one moment, so nobody sees one without the other', async (t) => {
    const lane = await withChat(t);

    const id = await lane.ask();

    const [job, chat] = [await lane.snapshot(`background-jobs/${id}`), await lane.snapshot('chats/c1')];
    assert.deepStrictEqual([job.data().status, chat.data().job], ['pending', id]);
    assert.ok(chat.updateTime.isEqual(job.createTime));
  });

  test('is not changed when the two cannot be stored, nor is the job there, and the use is given back', async (t) => {
    const lane = await withChat(t);
    failWrites(lane.admin, (docPath) => docPath.startsWith('background-jobs/'));

    await assert.rejects(lane.ask(), /Firestore write to background-jobs\/\w+ failed/);

    assert.deepStrictEqual(await lane.jobs(), []);
    assert.deepStrictEqual(await lane.read('chats/c1'), CHAT['chats/c1']);
    assert.deepStrictEqual(await lane.used(), [0, 0, 0]);
  });

  test('is not asked for when the limit is spent', async (t) => {
    let calls = 0;
    const lane = await withChat(t, undefined, { docs: { ...CHAT, 'users/ada': personOf('ada', usedTimes('essays', 4)) } });

    await assert.rejects(lane.start('essay', TOPIC, { feature: 'essays', store: () => { calls += 1; } }), { code: 429 });

    assert.strictEqual(calls, 0);
  });

  test('stops the start by a throw: the caller gets that error, no job is stored, and the use is given back', async (t) => {
    const lane = await withChat(t);
    const ctx = lane.asker({ uid: 'ada' });
    const store = async () => { throw ctx.report('This chat is gone', { code: 404 }); };

    await assert.rejects(ctx.jobs.start('essay', TOPIC, { feature: 'essays', store }), { message: 'This chat is gone', code: 404 });

    assert.deepStrictEqual(await lane.jobs(), []);
    assert.deepStrictEqual(await lane.used(), [0, 0, 0]);
  });
});

describe('the record of a job that fails', () => {
  test('is right in the moment a page hears of it, and is told the sentence', async (t) => {
    const lane = await withChat(t, async ({ ctx }) => { throw ctx.report('Pick another topic', { code: 400 }); });
    const id = await lane.ask();
    const failure = await lane.whenFailed(id);

    await lane.deliver(id);

    const { at } = await failure();
    const chat = await lane.snapshot('chats/c1');
    assert.deepStrictEqual([chat.data().job, chat.data().failures], [null, 1]);
    assert.ok(chat.updateTime.isEqual(at), 'both are of one write');
    assert.deepStrictEqual(lane.heard.at(-1), { uid: 'ada', data: TOPIC, id, error: 'Pick another topic' });
  });

  test('is right too when the job was stopped by its time', async (t) => {
    const begun = Promise.withResolvers();
    const lane = await withChat(t, () => { begun.resolve(); return new Promise(() => {}); });
    const id = await lane.ask();
    const failure = await lane.whenFailed(id);
    t.mock.timers.enable({ apis: CLOCK, now: Date.now() });
    const run = lane.deliver(id);
    await begun.promise;

    t.mock.timers.tick(530 * 1000);
    await run;

    const { at } = await failure();
    const chat = await lane.snapshot('chats/c1');
    assert.deepStrictEqual([chat.data().job, chat.data().failures], [null, 1]);
    assert.ok(chat.updateTime.isEqual(at), 'both are of one write');
    assert.strictEqual(lane.heard.at(-1).error, TOO_LONG);
  });

  test('is right too when the job was cut off twice, and is written once when two sweeps meet', async (t) => {
    const cutOff = jobDoc('cut-off', { status: 'processing', retryCount: 1 });
    const lane = await withChat(t, undefined, { docs: { 'chats/c1': { ...CHAT['chats/c1'], job: 'cut-off' }, 'background-jobs/cut-off': cutOff, 'users/ada': personOf('ada', usedTimes('essays', 1)) } });
    const failure = await lane.whenFailed('cut-off');
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + (31 * MINUTE) });
    meetAtReads(lane.admin, 2, ['background-jobs/cut-off']);

    await Promise.all([lane.sweep(), lane.sweep()]);

    const { at } = await failure();
    const chat = await lane.snapshot('chats/c1');
    assert.deepStrictEqual([chat.data().job, chat.data().failures], [null, 1]);
    assert.ok(chat.updateTime.isEqual(at), 'both are of one write');
    assert.strictEqual(lane.heard.at(-1).error, CUT_OFF);
  });

  test('whose own function throws leaves the job failed all the same, the use given back, and Sentry hears of that throw once', async (t) => {
    const lane = await withChat(t, async ({ ctx }) => { throw ctx.report('Pick another topic', { code: 400 }); });
    lane.work.failed = async () => { throw new Error('The chat has no such field'); };
    const id = await lane.ask();

    await lane.deliver(id);

    const { status, error, use } = await lane.job(id);
    assert.deepStrictEqual({ status, error, use }, { status: 'failed', error: 'Pick another topic', use: null });
    assert.deepStrictEqual(await lane.used(), [0, 0, 0]);
    assert.deepStrictEqual(lane.reported, ['The chat has no such field']);
  });

  test('hears nothing of a job that ends well', async (t) => {
    const lane = await withChat(t, async () => 'Done');
    const id = await lane.ask();

    await lane.deliver(id);

    assert.strictEqual((await lane.job(id)).status, 'completed');
    assert.deepStrictEqual(lane.heard, []);
    assert.strictEqual((await lane.read('chats/c1')).job, id);
  });
});

describe('the lines of a job', () => {
  // A word of each: of what the person sent, of a part, and of what came out
  const WORDS = ['tangerine', 'marmalade', 'cobblestone'];
  const DATA = { topic: 'tangerine' };

  /** A lane whose essay writes one part, with every line of the process read from here on. */
  async function recorded(t, end, options) {
    const lane = await jobsLane(t, { work: { essay: async (job) => { job.progress('marmalade'); return end(job); } }, ...options });

    return { ...lane, written: recordLines(t) };
  }

  /** That the lines name the job, its id and its owner, and hold no word of it. */
  function assertPrivate({ lines }, id) {
    assertNoneHolds(lines, WORDS);
    assert.ok(lines.some((line) => line.includes('essay') && line.includes(id) && line.includes('uid=ada')), `a line names the job, its id and its owner: ${lines.join('\n')}`);
  }

  for (const [how, status, end] of [
    ['ended well', 'completed', async () => 'cobblestone'],
    ['threw', 'failed', async () => { throw new Error('The model is asleep'); }],
  ]) {
    test(`that ${how} name it, its id and its owner, and none holds its data, a part or its result`, async (t) => {
      const lane = await recorded(t, end);

      const id = await lane.start('essay', DATA, { feature: 'essays' });
      await lane.deliver(id);

      assert.strictEqual((await lane.job(id)).status, status, 'the premise');
      assertPrivate(lane.written(), id);
    });
  }

  test('that was stopped by its time are the same', async (t) => {
    const begun = Promise.withResolvers();
    const lane = await recorded(t, () => { begun.resolve(); return new Promise(() => {}); });
    const id = await lane.start('essay', DATA, { feature: 'essays' });
    t.mock.timers.enable({ apis: CLOCK, now: Date.now() });
    const run = lane.deliver(id);
    await begun.promise;

    t.mock.timers.tick(530 * 1000);
    await run;

    assert.strictEqual((await lane.job(id)).status, 'failed', 'the premise');
    assertPrivate(lane.written(), id);
  });

  test('that was cut off are the same, started again and given up', async (t) => {
    const cutOff = (id, retryCount) => ({ [`background-jobs/${id}`]: jobDoc(id, { status: 'processing', retryCount, data: DATA, progress: 'marmalade' }) });
    const lane = await recorded(t, async () => 'cobblestone', { docs: { ...cutOff('cut-off-once', 0), ...cutOff('cut-off-twice', 1), 'users/ada': personOf('ada', usedTimes('essays', 2)) } });
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + (31 * MINUTE) });

    await lane.sweep();
    await lane.deliver('cut-off-once');

    assert.deepStrictEqual([(await lane.job('cut-off-once')).status, (await lane.job('cut-off-twice')).status], ['completed', 'failed'], 'the premise');
    assertPrivate(lane.written(), 'cut-off-once');
    assertPrivate(lane.written(), 'cut-off-twice');
  });
});
