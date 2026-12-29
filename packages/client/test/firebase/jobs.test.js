/**
 * How a page follows a background job by its id: `omega.jobs.follow()` tells each change as it
 * comes, and `omega.jobs.writeOut()` the same with the parts written out in between, its end told
 * once the last word stands.
 *
 * Each case is a real page with the real SDK over emulators of the suite's own, and a job's steps are
 * writes to its document, as the backend makes them. How fast a text is written is write-out.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs, happensWithin, SPAWN_TIMEOUT } = require('../lib/door.js');
const { LISTEN } = require('@omega.js/devkit/test/firebase-emulator');
const { startFirebase, connection } = require('../lib/emulator.js');
const { JOB_MODULES: modules, COUNTS, jobDoc, told, assertEachOnce } = require('../lib/jobs.js');

const wait = { timeout: SPAWN_TIMEOUT };
// A short look for something that must not come
const briefly = { timeout: 750, interval: 50 };

const STORY = 'Once upon a time a bee flew out to find the way to the sea, and nobody had told her how far it was. '.repeat(4).trim();

describe('jobs', { skip: needs('firebase', 'java') }, () => {
  let firebase;
  let jobs = 0;

  before(async () => { firebase = await startFirebase('jobs'); });
  after(() => firebase?.stop());

  /**
   * A page, and a job of the case's own, there when `fields` say how it stands.
   * @returns {Promise<object>} The page, with `id`; `write(fields)`, which stores the job anew; `listen(call)`, which
   *   has the page listen through `follow` or `writeOut`; and `heard()`, what its two callbacks were told
   */
  async function jobPage(fields, options = {}) {
    jobs += 1;
    const id = `job${jobs}`;
    const write = (changes) => firebase.seed(`background-jobs/${id}`, jobDoc(id, changes));
    if (fields) await write(fields);
    const opened = await firebase.page({ modules, ...options });

    return {
      ...opened,
      id,
      write,
      listen: (call) => opened.call(({ omega, page }, name, job) => {
        window.told = page.listener();
        window.stopJob = omega.jobs[name](job, window.told.onState, window.told.onError);
      }, call, id),
      heard: () => opened.call(() => window.told.heard),
    };
  }

  /** Wait until the page has heard <count> states: all of them. */
  const hears = (t, { heard }, count) => t.waitFor(async () => {
    const { states } = await heard();
    assert.ok(states.length >= count, `${states.length} of ${count}`);
    return states;
  }, wait);

  /** Wait until the last state the page heard passes this look. */
  const until = (t, { heard }, look) => t.waitFor(async () => look((await heard()).states.at(-1) ?? {}), wait);

  /** Whether the page hears one more thing in a short while. */
  async function isTold(t, { heard }) {
    const { states, errors } = await heard();

    return happensWithin(t, async () => assert.notDeepStrictEqual(await heard(), { states, errors }), briefly);
  }

  describe('follow()', () => {
    test('tells each step of a job in order, and ends by itself with it', async (t) => {
      const opened = await jobPage({});
      const steps = [
        { status: 'processing', progress: { steps: [['a', 1]], hint: 'x' } },
        { status: 'processing', progress: { steps: [['a', 1], ['b', 2]], hint: 'x' } },
        { status: 'completed', progress: { steps: [['a', 1], ['b', 2]], hint: 'x' }, result: 'Done' },
      ];

      await opened.listen('follow');
      await hears(t, opened, 1);
      for (const [at, step] of steps.entries()) {
        await opened.write(step);
        await hears(t, opened, at + 2);
      }

      const ends = await opened.heard();
      assert.deepStrictEqual(ends, { states: [{}, ...steps].map((step) => told(opened.id, step)), errors: [] });
      assert.deepStrictEqual(Object.keys(ends.states[1].progress), ['steps', 'hint'], 'the fields in the order they were written');
      await opened.write({ status: 'failed', error: 'Nobody hears this' });
      assert.strictEqual(await isTold(t, opened), false);
    });

    test('tells the result of a job that was over before the page came', async (t) => {
      const opened = await jobPage({ status: 'completed', result: { text: 'Done' } });

      await opened.listen('follow');

      assert.deepStrictEqual(await hears(t, opened, 1), [told(opened.id, { status: 'completed', result: { text: 'Done' } })]);
    });

    test('tells the error callback that a job is not there', async (t) => {
      const opened = await jobPage(null);

      await opened.listen('follow');

      await t.waitFor(async () => assert.deepStrictEqual(await opened.heard(), { states: [], errors: [{ code: 'not-found', message: 'This work is no longer there.' }] }), wait);
    });

    test('says nothing of a job while there is no connection, and goes on once it is back', async (t) => {
      const line = connection();
      const opened = await jobPage({ status: 'processing' }, { routes: { [LISTEN]: line.route } });
      line.drop();
      await opened.page.setOfflineMode(true);

      await opened.listen('follow');
      // Firestore's own answer without a connection, which says that there is no such document
      await opened.call(({ omega, page }, id) => {
        window.asked = [];
        omega.firestore.doc(`background-jobs/${id}`).onSnapshot((snapshot) => window.asked.push(snapshot.exists()), undefined, { includeMetadataChanges: true });
        return page.until(() => window.asked.length > 0);
      }, opened.id);
      assert.deepStrictEqual(await opened.call(() => window.asked), [false], 'the premise');
      assert.strictEqual(await isTold(t, opened), false);
      assert.deepStrictEqual(await opened.heard(), { states: [], errors: [] });

      line.restore();
      await opened.page.setOfflineMode(false);
      assert.deepStrictEqual(await hears(t, opened, 1), [told(opened.id, { status: 'processing' })]);
    });

    test('stopped before Firestore has loaded tells nothing', async (t) => {
      const opened = await jobPage({ status: 'completed', result: 'Done' });

      await opened.call(({ omega, page }, id) => {
        window.told = page.listener();
        omega.jobs.follow(id, window.told.onState, window.told.onError)();
        return omega.firestore.doc(`background-jobs/${id}`).get().then(() => {});
      }, opened.id);

      assert.strictEqual(await isTold(t, opened), false);
      assert.deepStrictEqual(await opened.heard(), { states: [], errors: [] });
    });
  });

  describe('writeOut()', () => {
    /**
     * A job whose first text is being written on a page, and stands still in the middle of it.
     * @returns {Promise<object>} jobPage()'s, with `goOn()`, which lets the page write on, and `arrives(status)`, which
     *   waits until the page has that state from Firestore, whatever it tells of it
     */
    async function halfWritten(t) {
      const opened = await jobPage({});
      await opened.listen('writeOut');
      await hears(t, opened, 1);
      await opened.call(({ omega, page }, id) => {
        window.text = page.holdAtFirstSigns(window.told);
        omega.firestore.doc(`background-jobs/${id}`).onSnapshot((snapshot) => { window.arrived = snapshot.data().status; });
      }, opened.id);
      await opened.write({ status: 'processing', progress: STORY });
      await opened.call(() => window.text.standing);
      const { progress } = (await opened.heard()).states.at(-1);
      assert.ok(progress.length < STORY.length, `the premise: it is half written, ${progress.length} of ${STORY.length}`);
      assert.strictEqual(await isTold(t, opened), false, 'the premise: it stands still');

      return {
        ...opened,
        goOn: () => opened.call(() => window.text.release()),
        arrives: (status) => t.waitFor(async () => assert.strictEqual(await opened.call(() => window.arrived), status), wait),
      };
    }

    test('tells the end of a job only once its text stands, and once', async (t) => {
      const opened = await halfWritten(t);

      await opened.write({ status: 'completed', progress: STORY, result: STORY });
      await opened.arrives('completed');
      assert.strictEqual(await happensWithin(t, async () => assert.ok((await opened.heard()).states.some(({ status }) => status === 'completed')), briefly), false);
      await opened.goOn();
      await until(t, opened, ({ status }) => assert.strictEqual(status, 'completed'));

      const { states, errors } = await opened.heard();
      const [last, end] = states.slice(-2);
      assert.strictEqual(last.progress, STORY, 'the last word stands first');
      assert.deepStrictEqual([end.result, end.error, errors], [STORY, null, []]);
      assert.strictEqual(states.filter(({ status }) => status === 'completed').length, 1);
      const texts = states.map(({ progress }) => progress ?? '');
      assert.deepStrictEqual(texts.filter((text, at) => !STORY.startsWith(text) || text.length < (texts[at - 1] ?? '').length), [], 'and the text only ever grew');
    });

    test('tells a failure at once, in the middle of a text, and nothing of the text after it', async (t) => {
      const opened = await halfWritten(t);

      await opened.write({ status: 'failed', error: 'Pick another topic' });

      // The text still stands, so whoever finishes it first never gets to the failure
      await until(t, opened, (state) => assert.deepStrictEqual(state, told(opened.id, { status: 'failed', error: 'Pick another topic' })));
      await opened.goOn();
      assert.strictEqual(await isTold(t, opened), false);
    });

    test('tells at once what stood there before the page came, and writes the next part out', async (t) => {
      const [first, second] = [STORY.slice(0, 100), STORY];
      const opened = await jobPage({ status: 'processing', progress: first });

      await opened.listen('writeOut');
      const [arrived] = await hears(t, opened, 1);
      await opened.write({ status: 'processing', progress: second });
      await until(t, opened, ({ progress }) => assert.strictEqual(progress, second));

      assert.strictEqual(arrived.progress, first);
      const { states } = await opened.heard();
      assert.ok(states.some(({ progress }) => progress.length > first.length && progress.length < second.length), 'the second part grew');
    });

    for (const [named, parts] of Object.entries(COUNTS)) {
      test(`tells each change of ${named} once and whole, and never as nothing`, async (t) => {
        const opened = await jobPage({});
        await opened.listen('writeOut');

        await assertEachOnce({ parts, write: opened.write, hears: (count) => hears(t, opened, count) });
      });
    }

    test('keeps what stands while a job that was cut off starts again, until its new text comes', async (t) => {
      const opened = await jobPage({ status: 'processing', progress: STORY.slice(0, 60) });
      await opened.listen('writeOut');
      await hears(t, opened, 1);

      await opened.write({ status: 'pending', retryCount: 1 });
      await until(t, opened, ({ status }) => assert.strictEqual(status, 'pending'));
      await opened.write({ status: 'processing', retryCount: 1, progress: STORY.slice(0, 100) });
      await until(t, opened, ({ progress }) => assert.strictEqual(progress, STORY.slice(0, 100)));

      const texts = (await opened.heard()).states.map(({ progress }) => progress);
      assert.deepStrictEqual(texts.filter((text) => !text?.startsWith(STORY.slice(0, 60))), []);
    });

    test('tells the result of a job that was over by then at once', async (t) => {
      const opened = await jobPage({ status: 'completed', progress: STORY, result: STORY });

      await opened.listen('writeOut');

      const [{ status, result }] = await hears(t, opened, 1);
      assert.deepStrictEqual({ status, result }, { status: 'completed', result: STORY });
    });

    test('stopped in the middle of a text tells nothing more', async (t) => {
      const opened = await halfWritten(t);

      await opened.call(() => window.stopJob());
      await opened.goOn();
      await opened.write({ status: 'completed', progress: STORY, result: STORY });

      await opened.arrives('completed');
      assert.strictEqual(await isTold(t, opened), false);
    });
  });
});
