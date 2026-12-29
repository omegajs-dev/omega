/**
 * `omega.jobs.watch(name)`: a page's one call for a job of its brand's. It starts the job through
 * omega's own route, writes it out, and finds it again when the page is loaded anew in the middle. The
 * job is the tab's and the person's: another tab, or somebody else who signs in, does not see it.
 *
 * Each case is a real page with the real SDK over emulators of the suite's own. The backend is the
 * suite: its route stores the job, and a job's steps are writes to its document.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs, happensWithin, clientBundle, SPAWN_TIMEOUT } = require('../lib/door.js');
const { LISTEN } = require('@omega.js/devkit/test/firebase-emulator');
const { LOADED } = require('@omega.js/devkit/test/page-bundle');
const { startFirebase, uidOf } = require('../lib/emulator.js');
const { JOB_MODULES: modules, COUNTS, jobDoc, told, assertEachOnce } = require('../lib/jobs.js');

const START = 'POST /omega/background-jobs';
const FIRST_PART = 'Bees dance to tell';
const ESSAY = 'Bees dance to tell each other where the flowers are.';

const wait = { timeout: SPAWN_TIMEOUT };
// A short look for something that must not come
const briefly = { timeout: 750, interval: 50 };

describe('jobs-watch', { skip: needs('firebase', 'java') }, () => {
  let firebase;
  let jobs = 0;

  before(async () => { firebase = await startFirebase('jobs-watch'); });
  after(() => firebase?.stop());

  /** Store how a job stands. */
  const write = (id, fields) => firebase.seed(`background-jobs/${id}`, jobDoc(id, fields));

  /** Take a job's document away, as the nightly job does. */
  async function remove(id) {
    const { ok } = await fetch(`http://127.0.0.1:${firebase.ports.firestore}/v1/projects/${firebase.projectId}/databases/(default)/documents/background-jobs/${id}`, {
      method: 'DELETE', headers: { authorization: 'Bearer owner' },
    });
    assert.ok(ok, 'the document is removed');
  }

  // Runs in the page: watch the essays from now on, what is heard kept in `window.told`
  const watching = ({ omega, page }) => {
    window.told = page.listener();
    window.essay = omega.jobs.watch('essay', window.told.onState, window.told.onError);
  };

  /**
   * A page that watches its essays, <person> signed in on it when there is one.
   * @returns {Promise<object>} The page, with `start(data)`, which answers the id; `heard()`; `loadAgain(meanwhile)`, the
   *   same tab loaded anew and watching again, `meanwhile` done while no page is open; `starts()`, each request for a
   *   new job; and `asksFor(id)`, how many calls to Firestore name that job
   */
  async function watchPage({ person, answer } = {}) {
    // The backend: it stores the job as its caller's, and answers its id
    const store = async ({ body: { data }, headers }) => {
      jobs += 1;
      const id = `essay${jobs}`;
      await write(id, { owner: uidOf(headers.authorization), data });
      return { json: { job: id } };
    };
    const opened = await firebase.page({ modules, routes: { [START]: (request) => (answer?.(request) ?? store(request)) } });
    if (person) await opened.call(({ omega, auth }, given) => auth.signIn(omega, given), person);
    await opened.call(watching);

    return {
      ...opened,
      start: (data) => opened.call((loaded, sent) => window.essay.start(sent), data),
      heard: () => opened.call(() => window.told.heard),
      async loadAgain(meanwhile = async () => {}) {
        const address = opened.page.url();
        await opened.page.goto('about:blank');
        await meanwhile();
        await opened.page.goto(address);
        await opened.load(modules);
        await opened.call(async ({ omega }, config) => { await omega.initialize(config); await omega.auth.settled; }, firebase.config);
        await opened.call(watching);
      },
      starts: () => opened.requests(START).map(({ body }) => body),
      asksFor: (id) => opened.requests(LISTEN).filter(({ body }) => JSON.stringify(body ?? '').includes(id)).length,
    };
  }

  /** Wait until the last state the page heard passes this look. */
  const until = (t, { heard }, look) => t.waitFor(async () => look((await heard()).states.at(-1) ?? {}), wait);

  /** Whether the page hears one more thing in a short while. */
  async function isTold(t, { heard }) {
    const before = await heard();

    return happensWithin(t, async () => assert.notDeepStrictEqual(await heard(), before), briefly);
  }

  /** A page on which an essay is under way, its first part written out. */
  async function underWay(t, options) {
    const opened = await watchPage(options);
    const id = await opened.start({ topic: 'Bees' });
    const { owner } = await firebase.read(`background-jobs/${id}`);
    await write(id, { owner, status: 'processing', progress: FIRST_PART });
    await until(t, opened, ({ progress }) => assert.strictEqual(progress, FIRST_PART));

    return { ...opened, id, step: (fields) => write(id, { owner, ...fields }) };
  }

  const DONE = { status: 'completed', progress: ESSAY, result: ESSAY };

  test('start() sends what the job takes, answers its id, and the job is heard to its end, written out', async (t) => {
    const opened = await underWay(t);

    await opened.step(DONE);
    await until(t, opened, ({ status }) => assert.strictEqual(status, 'completed'));

    assert.deepStrictEqual(opened.starts(), [{ name: 'essay', data: { topic: 'Bees' } }]);
    const { states, errors } = await opened.heard();
    assert.deepStrictEqual([states.at(-1), errors], [told(opened.id, DONE), []]);
    assert.ok(states.some(({ progress }) => progress?.length > 0 && progress.length < FIRST_PART.length), 'the text grew');
  });

  test('a table goes out with the start, and comes back as the result it is', async (t) => {
    const opened = await watchPage();
    const table = [['Bees', 3], ['Ants', 4]];

    const id = await opened.start({ table });
    await write(id, { status: 'completed', data: { table }, result: { table } });

    await until(t, opened, (state) => assert.deepStrictEqual(state, told(id, { status: 'completed', result: { table } })));
    assert.deepStrictEqual(opened.starts(), [{ name: 'essay', data: { table } }]);
  });

  for (const [named, parts] of Object.entries(COUNTS)) {
    test(`each change of ${named} is heard once and whole, and never as nothing`, async (t) => {
      const opened = await watchPage();
      const id = await opened.start({ topic: 'Bees' });

      await assertEachOnce({
        parts,
        write: (fields) => write(id, fields),
        hears: (count) => t.waitFor(async () => {
          const { states } = await opened.heard();
          assert.ok(states.length >= count, `${states.length} of ${count}`);
          return states;
        }, wait),
      });
    });
  }

  test('a page loaded again in the middle tells at once what stands there, goes on to the end, and starts nothing', async (t) => {
    const opened = await underWay(t);

    await opened.loadAgain();
    await t.waitFor(async () => assert.ok((await opened.heard()).states.length > 0), wait);
    const [first] = (await opened.heard()).states;
    await opened.step(DONE);
    await until(t, opened, ({ status }) => assert.strictEqual(status, 'completed'));

    assert.deepStrictEqual(first, told(opened.id, { status: 'processing', progress: FIRST_PART }));
    assert.strictEqual((await opened.heard()).states.at(-1).result, ESSAY);
    assert.strictEqual(opened.starts().length, 1);
  });

  test('a page loaded again after its job has ended tells the result at once', async (t) => {
    const opened = await underWay(t);

    await opened.loadAgain(() => opened.step(DONE));

    await until(t, opened, ({ status, result }) => assert.deepStrictEqual([status, result], ['completed', ESSAY]));
    assert.deepStrictEqual((await opened.heard()).states.map(({ status }) => status), ['completed']);
  });

  for (const [what, end] of [
    ['has failed', ({ step }) => step({ status: 'failed', error: 'Pick another topic' })],
    ['is gone', ({ id }) => remove(id)],
  ]) {
    test(`a page loaded again after its job ${what} says nothing of it, and the next one asks for nothing`, async (t) => {
      const opened = await underWay(t);
      const asksBefore = opened.asksFor(opened.id);

      await opened.loadAgain(() => end(opened));
      await t.waitFor(() => assert.ok(opened.asksFor(opened.id) > asksBefore, 'the premise: it looks for its job'), wait);
      assert.strictEqual(await isTold(t, opened), false);
      assert.deepStrictEqual(await opened.heard(), { states: [], errors: [] });

      const asked = opened.asksFor(opened.id);
      await opened.loadAgain();
      assert.strictEqual(await happensWithin(t, () => assert.ok(opened.asksFor(opened.id) > asked), briefly), false);
    });
  }

  test('a start that is refused rejects with the sentence and the code, and the job before it goes on', async (t) => {
    const FULL = 'You have used all 4 of your Essays this month (4/4). Upgrade your plan for more.';
    let isFull = false;
    const opened = await underWay(t, { answer: () => (isFull ? { status: 429, body: FULL } : undefined) });
    isFull = true;

    const refused = await opened.call(() => window.essay.start({ topic: 'Ants' }).then(() => null, ({ message, code }) => ({ message, code })));
    await opened.step(DONE);

    assert.deepStrictEqual(refused, { message: FULL, code: 429 });
    await until(t, opened, (state) => assert.deepStrictEqual(state, told(opened.id, DONE)));
  });

  test('another person who signs in hears nothing more of the first one\'s job, a page loaded again included', async (t) => {
    const [ada, ben] = [await firebase.account(), await firebase.account()];
    const opened = await underWay(t, { person: ada });

    await opened.call(({ omega, auth }, given) => auth.signIn(omega, given), ben);
    const { states } = await opened.heard();
    await opened.step(DONE);

    assert.strictEqual(await isTold(t, opened), false);
    assert.deepStrictEqual((await opened.heard()).states, states);
    await opened.loadAgain();
    // Not even when she is back: the tab has forgotten it
    await opened.call(({ omega, auth }, given) => auth.signIn(omega, given), ada);
    await opened.loadAgain();
    assert.strictEqual(await isTold(t, opened), false);
    assert.deepStrictEqual(await opened.heard(), { states: [], errors: [] });
  });

  test('a visitor who signs in keeps their job, on the page and after it is loaded again', async (t) => {
    const ada = await firebase.account();
    const opened = await underWay(t);

    await opened.call(({ omega, auth }, given) => auth.signIn(omega, given), ada);
    await opened.step({ status: 'processing', progress: ESSAY });
    await until(t, opened, ({ progress }) => assert.strictEqual(progress, ESSAY));
    await opened.loadAgain();
    await opened.step(DONE);

    await until(t, opened, (state) => assert.deepStrictEqual(state, told(opened.id, DONE)));
  });

  test('stop() ends it: nothing more is heard, and a page loaded again finds nothing', async (t) => {
    const opened = await underWay(t);

    await opened.call(() => window.essay.stop());
    await opened.step(DONE);

    assert.strictEqual(await isTold(t, opened), false);
    await opened.loadAgain();
    assert.strictEqual(await isTold(t, opened), false);
    assert.deepStrictEqual(await opened.heard(), { states: [], errors: [] });
  });

  test('a second tab does not see the job of the first', async (t) => {
    const opened = await underWay(t);
    const { code } = await clientBundle(modules, {});
    const tab = await opened.page.browserContext().newPage();
    await tab.goto(opened.page.url());
    await tab.evaluate(`(() => { ${code}\n })()`);

    await tab.evaluate(async (name, config) => {
      const { omega, page } = globalThis[name];
      await omega.initialize(config);
      window.told = page.listener();
      omega.jobs.watch('essay', window.told.onState, window.told.onError);
    }, LOADED, firebase.config);

    const isHeard = async () => assert.notDeepStrictEqual(await tab.evaluate(() => window.told.heard), { states: [], errors: [] });
    assert.strictEqual(await happensWithin(t, isHeard, briefly), false);
  });
});
