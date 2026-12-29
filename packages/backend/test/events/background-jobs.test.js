/**
 * Test: a background job, from its start in a route to its end in the trigger: who it
 * belongs to, whose use it counts, the parts it writes while it works, and that it ends
 * once, well or badly, with a counted use given back for a bad end. What a brand's own
 * record hears of it is background-job-record.test.js's, and the sweep cron-job-sweep.test.js's.
 *
 * Each case is a real instance over a project of its own on the emulator (_jobs-lane.js). A case
 * about seconds moves the clock itself; every write under it is a real one.
 */
const assert = require('node:assert/strict');
const { describe, test, captureConsole, happensWithin, writeTree, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

// omega has jobs of its own in a folder of the package, which no case may write to. So this file's
// process has another one, named before anything reads it.
const frameworkDirs = require('../../dist/omega/framework-dirs.js');
const FRAMEWORK_JOB = `export default async () => 'omega wrote it';\n`;
frameworkDirs.FRAMEWORK_JOBS_DIR = writeTree({ 'essay.js': FRAMEWORK_JOB, 'data-copy.js': FRAMEWORK_JOB }, 'omega-framework-jobs-');

const { jobsLane, jobFile, jobDoc, from, usedTimes, personOf, MINUTE } = require('../lib/_jobs-lane.js');
const { failWrites, meetAtReads } = require('../lib/_firestore-faults.js');

const wait = { timeout: SPAWN_TIMEOUT };
// A short look for something that must not come
const briefly = { timeout: 500, interval: 50 };

const TOPIC = { topic: 'Bees' };
const COUNTED = { feature: 'essays' };
const TOO_LONG = 'This took too long and was stopped. Please try again.';
const FULL = 'You have used all 4 of your Essays this month (4/4). Upgrade your plan for more.';

/** That a start was refused, stored nothing, and left every counter as it was. */
async function assertNothingStarted(lane, { ada = [0, 0, 0] } = {}) {
  assert.deepStrictEqual(await lane.jobs(), [], 'no job is stored');
  assert.deepStrictEqual(await lane.used('ada'), ada, 'and no use is counted');
  assert.deepStrictEqual(await lane.usedByVisitors(), {});
}

/** What a page would read of a job. */
const seenOf = ({ status, progress, result, error }) => ({ status, progress, result, error });

describe('the start of a background job', () => {
  test('answers the id of a job that waits, with its owner and its data', async (t) => {
    const lane = await jobsLane(t);

    const id = await lane.start('essay', TOPIC);

    assert.match(id, /^[A-Za-z0-9]{20}$/);
    const { name, owner, status, data, result, error, use, retryCount, metadata } = await lane.job(id);
    assert.deepStrictEqual({ name, owner, status, data, result, error, use, retryCount }, { name: 'essay', owner: 'ada', status: 'pending', data: TOPIC, result: null, error: null, use: null, retryCount: 0 });
    assert.ok(metadata.created.timestampUNIX > 0 && metadata.updated.timestampUNIX > 0, 'and says when it came in');
  });

  test('of a name with no file throws naming the file, and so does one that climbs out of the folder', async (t) => {
    const lane = await jobsLane(t, { files: { 'jobs/essay.js': jobFile('essay'), 'routes/essays/post.js': jobFile('essay') } });

    await assert.rejects(lane.start('esay', TOPIC, COUNTED), { message: 'No job named esay: src/jobs/esay.js does not exist' });
    await assert.rejects(lane.start('../routes/essays/post', TOPIC, COUNTED), { message: 'No job named ../routes/essays/post: src/jobs/../routes/essays/post.js does not exist' });

    await assertNothingStarted(lane);
  });

  test('takes omega\'s own job where the brand has no file of that name, and the brand\'s where both have one', async (t) => {
    const lane = await jobsLane(t, { work: { essay: async () => 'the brand wrote it' } });

    const results = [];
    for (const name of ['data-copy', 'essay']) {
      const id = await lane.start(name);
      await lane.deliver(id);
      results.push((await lane.job(id)).result);
    }

    assert.deepStrictEqual(results, ['omega wrote it', 'the brand wrote it']);
  });

  test('with a feature whose limit is spent is the 429 of the counter, and stores nothing', async (t) => {
    const lane = await jobsLane(t, { docs: { 'users/ada': personOf('ada', usedTimes('essays', 4)) } });

    await assert.rejects(lane.start('essay', TOPIC, COUNTED), { message: FULL, code: 429 });

    await assertNothingStarted(lane, { ada: [4, 4, 4] });
  });

  test('with 201 KB of data is a 413 that counts nothing, its signs measured in bytes', async (t) => {
    const lane = await jobsLane(t);

    // Two bytes each, so it is under the limit for whoever counts the signs
    await assert.rejects(lane.start('essay', { text: 'ä'.repeat(100_500) }, COUNTED), { message: 'This is too large to start: a job takes 200 KB at most', code: 413 });

    await assertNothingStarted(lane);
  });

  test('by a visitor belongs to nobody, and is counted on their address', async (t) => {
    const lane = await jobsLane(t);

    const id = await lane.startAsVisitor(from('203.0.113.7'));

    assert.strictEqual((await lane.job(id)).owner, null);
    assert.deepStrictEqual(await lane.usedByVisitors(), { '203.0.113.7': [1, 1, 1] });
  });

  test('by a nightly job for an account belongs to that account, and is counted on it', async (t) => {
    const lane = await jobsLane(t, { people: ['ada', 'ben'] });
    const nightly = lane.asker();

    const id = await nightly.forUser('ben').jobs.start('essay', TOPIC, { ...COUNTED, usage: nightly.usage.forUser('ben') });

    assert.strictEqual((await lane.job(id)).owner, 'ben');
    assert.deepStrictEqual([await lane.used('ben'), await lane.used('ada')], [[1, 1, 1], [0, 0, 0]]);
  });

  test('counted on a third person throws, and stores and counts nothing', async (t) => {
    const lane = await jobsLane(t, { people: ['ada', 'ben'] });
    const ctx = lane.asker({ uid: 'ada' });

    await assert.rejects(ctx.jobs.start('essay', TOPIC, { ...COUNTED, usage: ctx.usage.forUser('ben') }), { message: 'A job\'s use is counted on its owner or on a visitor\'s address, not on another account' });

    await assertNothingStarted(lane);
    assert.deepStrictEqual(await lane.used('ben'), [0, 0, 0]);
  });

  test('on a backend that runs as a server throws, and stores and counts nothing', async (t) => {
    const lane = await jobsLane(t);
    lane.omega.options.projectType = 'custom';

    await assert.rejects(lane.start('essay', TOPIC, COUNTED), { message: 'Background jobs need Cloud Functions: this backend runs as a server' });

    await assertNothingStarted(lane);
  });
});

describe('the run of a background job', () => {
  test('ends completed with what the file returned, and its use is counted for good', async (t) => {
    const lane = await jobsLane(t, { work: { essay: async ({ data }) => ({ text: `Done: ${data.topic}` }) } });

    const { status, result, error, use, metadata } = await lane.run(TOPIC);

    assert.deepStrictEqual({ status, result, error, use }, { status: 'completed', result: { text: 'Done: Bees' }, error: null, use: null });
    assert.ok(metadata.completed.timestampUNIX > 0);
    assert.deepStrictEqual(await lane.used(), [1, 1, 1]);
  });

  test('of an event that is delivered twice at the same moment happens once', async (t) => {
    let runs = 0;
    const lane = await jobsLane(t, { work: { essay: async () => { runs += 1; } } });
    const id = await lane.start();
    meetAtReads(lane.admin, 2, [`background-jobs/${id}`]);

    await Promise.all([lane.deliver(id), lane.deliver(id)]);

    assert.strictEqual(runs, 1);
    assert.strictEqual((await lane.job(id)).status, 'completed');
  });

  test('knows its owner: a use the file counts itself is counted on them', async (t) => {
    const lane = await jobsLane(t, { work: { essay: async ({ ctx, user }) => { await ctx.usage.consume('words', 900); return user.uid; } } });

    const { result } = await lane.run(TOPIC);

    assert.strictEqual(result, 'ada');
    assert.deepStrictEqual(await lane.used('ada', 'words'), [900, 900, 900]);
  });

  test('of an owner whose account is gone never begins, and the job is removed', async (t) => {
    let runs = 0;
    const lane = await jobsLane(t, { work: { essay: async () => { runs += 1; } }, docs: { 'background-jobs/of-grace': jobDoc('of-grace', { owner: 'grace', use: null }) } });

    await lane.deliver('of-grace');

    assert.strictEqual(await lane.job('of-grace'), undefined);
    assert.strictEqual(runs, 0);
  });

  test('of an owner who was turned off after the start never begins: the job ends as failed and says so, and the use is given back', async (t) => {
    let runs = 0;
    const lane = await jobsLane(t, { work: { essay: async () => { runs += 1; } } });
    const id = await lane.start('essay', TOPIC, COUNTED);
    await lane.admin.firestore().doc('users/ada').update({ 'auth.disabled': true });

    await lane.deliver(id);

    const { status, error, use } = await lane.job(id);
    assert.deepStrictEqual({ runs, status, error, use }, { runs: 0, status: 'failed', error: 'This account has been disabled. Please contact support.', use: null });
    assert.deepStrictEqual(await lane.used(), [0, 0, 0]);
  });
});

describe('the parts of a background job', () => {
  /** The writes that brought a part alone: one that ends the job sets its status too. */
  const partsOf = (writes) => writes.filter(({ progress, status }) => progress !== undefined && status === undefined);

  test('five of them within half a second write none by itself, and the last one stands beside the result', async (t) => {
    const lane = await jobsLane(t, {
      work: {
        essay: async ({ progress }) => {
          for (const part of ['One', 'One two', 'One two three', 'One two three four', 'One two three four five']) progress(part);
          return 'Done';
        },
      },
    });
    const id = await lane.start();
    const writes = lane.writesOf(id);

    await lane.deliver(id);

    assert.deepStrictEqual(partsOf(writes), []);
    assert.deepStrictEqual(seenOf(await lane.job(id)), { status: 'completed', progress: 'One two three four five', result: 'Done', error: null });
  });

  test('one every tenth of a second for eleven seconds writes four before the end, 3 seconds apart, each the newest of its moment', async (t) => {
    const newest = [];
    let writes = [];
    const lane = await jobsLane(t, {
      work: {
        essay: async ({ job, progress }) => {
          for (let n = 1; n <= 110; n += 1) {
            newest.push(`Part ${n}`);
            progress(newest.at(-1));
            const before = partsOf(writes).length;
            t.mock.timers.tick(100);
            // A write under way lands before the clock goes on
            await new Promise(setImmediate);
            const [written] = partsOf(writes).slice(before);
            if (written) {
              assert.strictEqual(JSON.parse(written.progress), newest.at(-1));
              await t.waitFor(async () => assert.strictEqual((await lane.stored(job.id)).progress, written.progress), wait);
              await lane.stored(job.id);
            }
          }
          return 'Done';
        },
      },
    });
    const id = await lane.start();
    writes = lane.writesOf(id);
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
    const began = Date.now();

    await lane.deliver(id);

    const times = partsOf(writes).map(({ at }) => at - began);
    assert.strictEqual(times.length, 4, `written at ${times.join(', ')}`);
    assert.ok(times[0] >= 1000 && times[0] < 1200, `the first after 1 second, so there is a sentence to show: ${times[0]}`);
    times.slice(1).forEach((at, index) => assert.ok(at - times[index] >= 3000 && at - times[index] < 3200, `then one every 3 seconds: ${times.join(', ')}`));
    assert.deepStrictEqual(seenOf(await lane.job(id)), { status: 'completed', progress: 'Part 110', result: 'Done', error: null });
  });

  test('one that is an object with a list inside a list reads back the same, its fields in the order they were written', async (t) => {
    const lane = await jobsLane(t, { work: { essay: async ({ progress }) => { progress({ steps: [['Take', 3], ['Divide']], hint: 'Try it' }); } } });

    const { status, progress } = await lane.run(TOPIC);

    assert.strictEqual(status, 'completed');
    assert.strictEqual(JSON.stringify(progress), '{"steps":[["Take",3],["Divide"]],"hint":"Try it"}');
  });

  test('one of 101 KB is not written, one warning says so, and the job ends as it would', async (t) => {
    const lane = await jobsLane(t, {
      work: {
        essay: async ({ progress }) => {
          progress('x'.repeat(101_000));
          // Past the moment of the first part, which would be this one
          t.mock.timers.tick(1500);
          await new Promise(setImmediate);
          return 'Done';
        },
      },
    });
    const id = await lane.start();
    const writes = lane.writesOf(id);
    const { warn } = captureConsole(t, ['warn'], { raw: true });
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });

    await lane.deliver(id);

    assert.deepStrictEqual(partsOf(writes), []);
    assert.strictEqual(warn.length, 1, 'one warning');
    const { status, progress, result } = await lane.job(id);
    assert.deepStrictEqual({ status, progress, result }, { status: 'completed', progress: null, result: 'Done' });
  });

  // Each is 200,000 bytes of JSON, and a number takes more room in a document than a text's letter
  for (const [named, data] of [['a long text', { text: 'x'.repeat(199_989) }], ['a list of small numbers', { list: Array(99_995).fill(1) }]]) {
    test(`and ${named} as the data, both at their limits, fit the 512,000 bytes of the event that starts a cut-off job again`, async (t) => {
      const lane = await jobsLane(t, { work: { essay: async (job) => Buffer.byteLength(JSON.stringify(job.data)) } });
      const id = await lane.start('essay', data);
      // A run that ended without a word, its last part the largest one there is
      await lane.admin.firestore().doc(`background-jobs/${id}`).update({ status: 'processing', progress: JSON.stringify('y'.repeat(99_998)) });
      const before = await lane.sizeOf(id);
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() + (31 * MINUTE) });

      await lane.sweep();

      // Google's event holds the document as it was and as it is
      const event = before + await lane.sizeOf(id);
      assert.ok(event < 512_000, `${event} bytes`);
      const { status, retryCount } = await lane.stored(id);
      assert.deepStrictEqual({ status, retryCount }, { status: 'pending', retryCount: 1 }, 'the premise: it is put back');
      await lane.deliver(id);
      assert.strictEqual((await lane.job(id)).result, 200_000, 'and its second run gets the data whole');
    });
  }
});

describe('what goes into a background job and what comes out', () => {
  test('may be a table, a list in a list, which each side gets as the other gave it', async (t) => {
    const table = [['Bees', 3], ['Ants', null], []];
    const lane = await jobsLane(t, { work: { essay: async ({ data }) => ({ table: data.table.toReversed(), had: data }) } });

    const { id, status, result } = await lane.run({ table });

    assert.deepStrictEqual({ status, result }, { status: 'completed', result: { table: table.toReversed(), had: { table } } });
    // Firestore refuses a list in a list and its emulator does not, so the document itself is looked at
    const document = await lane.stored(id);
    assert.deepStrictEqual([document.data, document.result], [{ table }, result].map((value) => JSON.stringify(value)));
  });

  // What JSON throws on, leaves out in silence or turns into something else
  const circle = {};
  circle.self = circle;
  const UNFIT = {
    'a circle': circle,
    'a function': { write: () => {} },
    'a symbol': { kind: Symbol('bee') },
    'no number': { count: NaN },
    'a BigInt': { count: 3n },
    'a Map': { counts: new Map([['Bees', 3]]) },
    'a gap in a list': { list: ['Bees', undefined] },
  };

  test('is never a value JSON has no word for: as the data each stops the start, which stores and counts nothing', async (t) => {
    const lane = await jobsLane(t);

    for (const [named, value] of Object.entries(UNFIT)) await assert.rejects(lane.start('essay', value, COUNTED), Error, named);

    await assertNothingStarted(lane);
  });

  test('is never a value JSON has no word for: as the result each ends the job as failed, and the use is given back', async (t) => {
    let value;
    const lane = await jobsLane(t, { work: { essay: async () => value } });

    const ends = {};
    for (const named of Object.keys(UNFIT)) {
      value = UNFIT[named];
      const { status, result, error } = await lane.run(TOPIC);
      ends[named] = { status, result, saysWhy: Boolean(error) };
    }

    assert.deepStrictEqual(ends, Object.fromEntries(Object.keys(UNFIT).map((named) => [named, { status: 'failed', result: null, saysWhy: true }])));
    assert.deepStrictEqual(await lane.used(), [0, 0, 0]);
  });
});

describe('a background job that fails', () => {
  /** That a job of Ada's ended with this sentence, no part left, and gave its essay back once. */
  async function assertFailed(lane, { id, status, error, progress, result, use }, sentence) {
    assert.deepStrictEqual({ status, error, progress, result, use }, { status: 'failed', error: sentence, progress: null, result: null, use: null });

    // A late second delivery finds it ended
    await lane.deliver(id);
    assert.deepStrictEqual(await lane.used(), [0, 0, 0]);
  }

  test('by a throw with a 4xx tells that sentence and gives the use back once, and Sentry hears nothing', async (t) => {
    const lane = await jobsLane(t, { work: { essay: async ({ ctx, progress }) => { progress('Once upon'); throw ctx.report('Pick another topic', { code: 400 }); } } });

    await assertFailed(lane, await lane.run(TOPIC), 'Pick another topic');

    assert.deepStrictEqual(lane.reported, []);
  });

  test('by a plain throw ends the same way, and Sentry hears of it once', async (t) => {
    const lane = await jobsLane(t, { work: { essay: async ({ progress }) => { progress('Once upon'); throw new Error('The model is asleep'); } } });

    await assertFailed(lane, await lane.run(TOPIC), 'The model is asleep');

    assert.deepStrictEqual(lane.reported, ['The model is asleep']);
  });

  test('by its time is stopped after 530 seconds, not before, and nothing the file does later is heard', async (t) => {
    const [begun, late, over] = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()];
    const lane = await jobsLane(t, {
      work: {
        essay: async ({ progress }) => {
          begun.resolve();
          await late.promise;
          progress('Later still');
          over.resolve();
          return 'Too late';
        },
      },
    });
    const id = await lane.start('essay', TOPIC, COUNTED);
    const isNow = (status) => async () => assert.strictEqual((await lane.job(id)).status, status);
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
    const run = lane.deliver(id);
    await begun.promise;

    t.mock.timers.tick((530 * 1000) - 1);
    assert.strictEqual(await happensWithin(t, isNow('failed'), briefly), false, 'a millisecond short of it the job still runs');
    t.mock.timers.tick(1);
    await run;

    const stopped = await lane.job(id);
    await assertFailed(lane, stopped, TOO_LONG);
    late.resolve();
    await over.promise;
    t.mock.timers.tick(5000);
    assert.strictEqual(await happensWithin(t, async () => assert.notDeepStrictEqual(await lane.job(id), stopped), briefly), false);
  });

  test('by a result over 1 MB does not stay on its way', async (t) => {
    const lane = await jobsLane(t, { work: { essay: async () => 'x'.repeat(1_100_000) } });

    const job = await lane.run(TOPIC);

    assert.ok(job.error, 'it says why');
    await assertFailed(lane, job, job.error);
  });

  test('of a visitor by an IPv6 address gives the use back on the counter it was counted on', async (t) => {
    const lane = await jobsLane(t, { work: { essay: async () => { throw new Error('The model is asleep'); } } });
    const id = await lane.startAsVisitor(from('2001:db8:1:2:3:4:5:6'));
    const [[key, counted]] = Object.entries(await lane.usedByVisitors());
    assert.deepStrictEqual(counted, [1, 1, 1]);

    await lane.deliver(id);

    assert.strictEqual((await lane.job(id)).status, 'failed');
    assert.deepStrictEqual(await lane.usedByVisitors(), { [key]: [0, 0, 0] });
  });

  // Behind Cloudflare a brand with no edge key has only the visitor's word for their address. Their use
  // counts on that address alone, never in the day's number of all visitors together
  test('of a visitor whose address is only claimed gives the use back to them, and takes nothing off the number of all visitors', async (t) => {
    const lane = await jobsLane(t, {
      env: { OMEGA_EDGE_KEY: undefined },
      // A live project, since a demo one has no edge key to miss
      config: { cloud: { provider: 'firebase', config: { projectId: 'acme-live' } } },
      work: { essay: async () => { throw new Error('The model is asleep'); } },
    });
    // An address of Cloudflare's and one of Google's, as each adds its own
    const claimed = { 'x-forwarded-for': '162.158.1.1, 142.250.32.168', 'cf-connecting-ip': '203.0.113.7' };
    const counts = async () => ({ ...await lane.usedByVisitors(), all: await lane.usedByAll() });
    await lane.startAsVisitor(from('203.0.113.9'));
    const id = await lane.startAsVisitor(claimed);
    assert.deepStrictEqual(await counts(), { '203.0.113.7': [1, 1, 1], '203.0.113.9': [1, 1, 1], all: 1 }, 'the premise');
    const givenBack = { '203.0.113.7': [0, 0, 0], '203.0.113.9': [1, 1, 1], all: 1 };

    await lane.deliver(id);
    assert.deepStrictEqual(await counts(), givenBack, 'a run that failed');
    failWrites(lane.admin, (docPath) => docPath.startsWith('background-jobs/'));
    await assert.rejects(lane.startAsVisitor(claimed), /Firestore write to background-jobs/);
    assert.deepStrictEqual(await counts(), givenBack, 'a start that failed');
  });
});
