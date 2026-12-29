/**
 * Test: the files of a background job (`files` of `ctx.jobs.start()`): a picture of several
 * megabytes reaches the job's file as a path with the same bytes, a second run of a job that was cut
 * off has it too, and once the job is over nothing of it is left, in the bucket or on the disk.
 *
 * Each case has a project and a bucket of its own on the run's emulators (_jobs-lane.js).
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { initializeTestEnvironment, assertFails } = require('@firebase/rules-unit-testing');
const { describe, test, writeTree, emulator } = require('@omega.js/backend/test');
const { jobsLane, usedTimes, personOf, JOBS, MINUTE } = require('../lib/_jobs-lane.js');
const { failWrites } = require('../lib/_firestore-faults.js');

const COUNTED = { feature: 'essays' };
const TOPIC = { topic: 'Bees' };
const HOUR = 60 * MINUTE;
const SMALL = Buffer.from('a small picture');

/** A file on this machine holding these bytes: its path. */
const onDisk = (bytes) => path.join(writeTree({ 'photo.jpg': bytes }, 'omega-jobs-photo-'), 'photo.jpg');

/** A lane with a bucket, whose essay keeps where each file was and what it held, then ends as <end> says. */
async function withPhotos(t, end = async () => 'Done', options = {}) {
  const got = [];
  const work = {
    essay: async (job) => {
      got.push(...Object.values(job.files).map((file) => ({ file, bytes: jetpack.read(file, 'buffer') })));

      return end(job);
    },
  };

  return { ...await jobsLane(t, { bucket: true, work, ...options }), got };
}

/** That nothing of the files is left: not in the bucket, and not where the run had them. */
async function assertGone(lane) {
  assert.ok(lane.got.length > 0, 'the premise: the run had its file');
  assert.deepStrictEqual(await lane.kept(), []);
  assert.deepStrictEqual(lane.got.flatMap(({ file }) => [file, path.dirname(file)]).filter((place) => jetpack.exists(place)), []);
}

describe('the files a background job is started with', () => {
  for (const [named, filed] of [['a path', onDisk], ['a Buffer', (bytes) => bytes]]) {
    test(`reach it with the same bytes, 9 MB given as ${named}`, async (t) => {
      const photo = crypto.randomBytes(9 * 1024 * 1024);
      const lane = await withPhotos(t);

      const id = await lane.start('essay', TOPIC, { files: { photo: filed(photo) } });
      const { files } = await lane.job(id);
      await lane.deliver(id);

      assert.deepStrictEqual(files, { photo: { size: photo.length } });
      assert.strictEqual((await lane.job(id)).status, 'completed');
      assert.ok(lane.got[0].bytes.equals(photo));
    });
  }

  for (const [how, status, end] of [
    ['ended well', 'completed', async () => 'Done'],
    ['threw', 'failed', async () => { throw new Error('The model is asleep'); }],
  ]) {
    test(`are gone from the bucket and the disk once the job ${how}`, async (t) => {
      const lane = await withPhotos(t, end);
      const id = await lane.start('essay', TOPIC, { files: { photo: SMALL } });

      await lane.deliver(id);

      assert.strictEqual((await lane.job(id)).status, status, 'the premise');
      await assertGone(lane);
    });
  }

  test('are gone too once the job was stopped by its time', async (t) => {
    const begun = Promise.withResolvers();
    const lane = await withPhotos(t, () => { begun.resolve(); return new Promise(() => {}); });
    const id = await lane.start('essay', TOPIC, { files: { photo: SMALL } });
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
    const run = lane.deliver(id);
    await begun.promise;

    t.mock.timers.tick(530 * 1000);
    await run;

    assert.strictEqual((await lane.job(id)).status, 'failed', 'the premise');
    await assertGone(lane);
  });

  test('are there for the second run of a job that was cut off, which knows that it is one', async (t) => {
    const lane = await withPhotos(t, async ({ job }) => job.retryCount);
    const id = await lane.start('essay', TOPIC, { files: { photo: SMALL } });
    // A run that ended without a word
    await lane.admin.firestore().doc(`${JOBS}/${id}`).update({ status: 'processing' });
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + (31 * MINUTE) });

    await lane.sweep();
    await lane.deliver(id);

    const { status, result } = await lane.job(id);
    assert.deepStrictEqual({ status, result }, { status: 'completed', result: 1 });
    assert.ok(lane.got[0].bytes.equals(SMALL));
    await assertGone(lane);
  });

  test('are not uploaded when the limit is spent', async (t) => {
    const lane = await withPhotos(t, undefined, { docs: { 'users/ada': personOf('ada', usedTimes('essays', 4)) } });

    await assert.rejects(lane.start('essay', TOPIC, { ...COUNTED, files: { photo: SMALL } }), { code: 429 });

    assert.deepStrictEqual(await lane.kept(), []);
  });

  test('are gone again when the job cannot be stored', async (t) => {
    const lane = await withPhotos(t);
    failWrites(lane.admin, (docPath) => docPath.startsWith(`${JOBS}/`));

    await assert.rejects(lane.start('essay', TOPIC, { ...COUNTED, files: { photo: SMALL } }), /Firestore write to background-jobs\/\w+ failed/);

    assert.deepStrictEqual(await lane.kept(), []);
    assert.deepStrictEqual(await lane.used(), [0, 0, 0]);
  });

  test('need a bucket: without one the start names the command that makes it, and nothing is counted', async (t) => {
    const lane = await jobsLane(t);

    await assert.rejects(lane.start('essay', TOPIC, { ...COUNTED, files: { photo: SMALL } }), { message: 'The project has no storage bucket: run npx omega manage' });

    assert.deepStrictEqual(await lane.jobs(), []);
    assert.deepStrictEqual(await lane.used(), [0, 0, 0]);
  });
});

describe('the files nobody will read any more', () => {
  // The storage emulator dates a file itself, so the clock moves on and not the file
  test('are removed by the nightly job once they are 25 hours old, not at 23, and a file beside them stays', async (t) => {
    const lane = await withPhotos(t);
    await lane.bucket().file(`${JOBS}/left-behind/photo`).save(SMALL);
    await lane.bucket().file('pictures/photo').save(SMALL);
    const stored = Date.now();

    t.mock.timers.enable({ apis: ['Date'], now: stored + (23 * HOUR) });
    await lane.prune();
    const at23 = await lane.kept();
    t.mock.timers.setTime(stored + (25 * HOUR));
    await lane.prune();

    assert.deepStrictEqual(at23, [`${JOBS}/left-behind/photo`, 'pictures/photo']);
    assert.deepStrictEqual(await lane.kept(), ['pictures/photo']);
  });

  test('are read by nobody under the storage rules of a new brand, their own person included', async (t) => {
    const { config } = await emulator();
    const lane = await jobsLane(t, { bucket: true });
    const file = `${JOBS}/of-ada/photo`;
    await lane.bucket().file(file).save(SMALL);
    const env = await initializeTestEnvironment({
      projectId: config.cloud.config.projectId,
      storage: { host: '127.0.0.1', port: config.emulatorPorts.storage, rules: jetpack.read(path.join(__dirname, '..', '..', 'templates', 'storage.rules')) },
    });
    t.after(() => env.cleanup());

    assert.deepStrictEqual(await lane.kept(), [file], 'the premise: it is there');
    for (const client of [env.authenticatedContext('ada'), env.unauthenticatedContext()]) {
      await assertFails(client.storage(`gs://${lane.bucket().name}`).ref(file).getDownloadURL());
    }
  });
});
