const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { describe, test, before, mock, clientPage, SRC, SPAWN_TIMEOUT } = require('../lib/door.js');
const { errorWithCode } = require('../../src/modules/error-with-code.js');

const modules = { live: path.join(SRC, 'modules', 'live-page.js') };

// live-page is transport-free: the poller's only seam is the fetcher it is
// HANDED, so a case drives the real module with a real (in-memory) fetcher. What
// it draws, and the tab it watches, are a real page's.
let createFeedPoller;

// An omega.request-shaped fetcher: resolves with the body, throws an Error
// carrying `.code` — the exact contract omega.request()/createRequest honour.
function fetcherOf(answers) {
  const calls = [];
  const fetcher = async (path) => {
    calls.push(path);
    const next = answers.shift();
    if (next instanceof Error) {
      throw next;
    }
    return next;
  };
  return { fetcher, calls };
}

describe('live-page', () => {
  {
    before(async () => { ({ createFeedPoller } = await import('../../src/modules/live-page.js')); });

    test('live-page > createFeedPoller > requires a fetcher', async () => {
      assert.throws(() => createFeedPoller({ feeds: {} }), { message: /requires a fetcher/ });
    });

    test('live-page > createFeedPoller > refuses a feed the table does not declare', async () => {
      const { fetcher } = fetcherOf([]);
      const poller = createFeedPoller({ feeds: { board: { path: '/api/board', every: 1000 } }, fetcher });
      await assert.rejects((() => poller.read('nonsense'))(), { message: /no feed named "nonsense"/ });
    });

    test('live-page > createFeedPoller > records a good read and stamps it', async () => {
      const { fetcher, calls } = fetcherOf([{ issues: [1, 2] }]);
      const poller = createFeedPoller({ feeds: { board: { path: '/api/board', every: 1000 } }, fetcher });

      await poller.read('board');

      assert.deepStrictEqual(calls, ['/api/board'], 'the declared path');
      assert.strictEqual(poller.state.feeds.board.ok, true, 'the read landed');
      assert.deepStrictEqual(poller.state.feeds.board.data, { issues: [1, 2] }, 'carrying the body');
      assert.strictEqual(poller.state.feeds.board.reason, null, 'with nothing to explain');
      assert.ok(poller.state.stamp.startsWith('updated '), 'and the page knows when');
    });

    test('live-page > createFeedPoller > counts a read in flight and lets go of it', async () => {
      const seen = [];
      const { fetcher } = fetcherOf([{ ok: 1 }]);
      const poller = createFeedPoller({
        feeds: { board: { path: '/api/board', every: 1000 } },
        fetcher,
        onChange: () => seen.push(poller.state.pending),
      });

      await poller.read('board');

      assert.deepStrictEqual(seen, [1, 0], 'one in flight, then none — the chrome spinner draws off this');
    });

    test('live-page > createFeedPoller > reports a failed first read with its status and reason', async () => {
      const { fetcher } = fetcherOf([errorWithCode('Request failed with status 503', 503)]);
      const poller = createFeedPoller({ feeds: { board: { path: '/api/board', every: 1000 } }, fetcher });

      await poller.read('board');

      assert.strictEqual(poller.state.feeds.board.ok, false, 'it did not answer');
      assert.strictEqual(poller.state.feeds.board.data, null, 'with no body');
      assert.strictEqual(poller.state.feeds.board.status, 503, 'the status off the thrown error');
      assert.strictEqual(poller.state.feeds.board.reason, 'Request failed with status 503', 'and the sentence to show');
      assert.strictEqual(poller.state.pending, 0, 'a failure releases its in-flight slot too');
    });

    test('live-page > createFeedPoller > reports a transport failure that carries no status', async () => {
      const { fetcher } = fetcherOf([new Error('Failed to fetch')]);
      const poller = createFeedPoller({ feeds: { board: { path: '/api/board', every: 1000 } }, fetcher });

      await poller.read('board');

      assert.strictEqual(poller.state.feeds.board.status, null, 'unknown is null, never undefined on the page');
      assert.strictEqual(poller.state.feeds.board.reason, 'Failed to fetch', 'the browser sentence survives');
    });

    test('live-page > createFeedPoller > keeps the last good answer when a refresh fails, marked stale', async () => {
      const { fetcher } = fetcherOf([
        { issues: [1] },
        errorWithCode('Request failed with status 500', 500),
      ]);
      const poller = createFeedPoller({ feeds: { board: { path: '/api/board', every: 1000 } }, fetcher });

      await poller.read('board');
      await poller.read('board');

      assert.strictEqual(poller.state.feeds.board.ok, true, 'the page still has a board');
      assert.deepStrictEqual(poller.state.feeds.board.data, { issues: [1] }, 'the one it already had');
      assert.strictEqual(poller.state.feeds.board.stale, 'Request failed with status 500', 'named as stale, with why');
    });

    test('live-page > createFeedPoller > clears the stale mark when the feed answers again', async () => {
      const { fetcher } = fetcherOf([
        { issues: [1] },
        errorWithCode('Request failed with status 500', 500),
        { issues: [1, 2] },
      ]);
      const poller = createFeedPoller({ feeds: { board: { path: '/api/board', every: 1000 } }, fetcher });

      await poller.read('board');
      await poller.read('board');
      await poller.read('board');

      assert.deepStrictEqual(poller.state.feeds.board.data, { issues: [1, 2] }, 'the fresh answer replaces it');
      assert.strictEqual(poller.state.feeds.board.stale, undefined, 'and nothing is stale any more');
    });

    test('live-page > createFeedPoller > does not keep a failure behind a failure — two misses in a row is the failure', async () => {
      const { fetcher } = fetcherOf([
        errorWithCode('first miss', 500),
        errorWithCode('second miss', 500),
      ]);
      const poller = createFeedPoller({ feeds: { board: { path: '/api/board', every: 1000 } }, fetcher });

      await poller.read('board');
      await poller.read('board');

      assert.strictEqual(poller.state.feeds.board.ok, false, 'still down');
      assert.strictEqual(poller.state.feeds.board.reason, 'second miss', 'saying the latest reason');
      assert.strictEqual(poller.state.feeds.board.stale, undefined, 'a feed that never answered has nothing to hold');
    });

    test('live-page > createFeedPoller > names every feed that is not telling the truth', async () => {
      // readAll reads in declaration order, so the answers are queued that way:
      // pass one is repos-good/board-down, pass two repos-missed/board-back.
      const { fetcher } = fetcherOf([
        { roster: [] },
        errorWithCode('board is down', 500),
        errorWithCode('refresh missed', 500),
        { issues: [] },
      ]);
      const poller = createFeedPoller({
        feeds: {
          repos: { path: '/api/repos', every: 1000 },
          board: { path: '/api/board', every: 1000 },
        },
        fetcher,
      });

      await poller.readAll(false);
      assert.deepStrictEqual(poller.staleFeeds(), [{ name: 'board', reason: 'board is down' }], 'the outright failure');

      await poller.readAll(false);
      assert.deepStrictEqual(poller.staleFeeds(), [{ name: 'repos', reason: 'refresh missed' }], 'and a last-good answer behind a failed refresh, with the refresh reason');
    });

    test('live-page > createFeedPoller > reads every declared feed on readAll', async () => {
      const { fetcher, calls } = fetcherOf([{ a: 1 }, { b: 2 }]);
      const poller = createFeedPoller({
        feeds: {
          repos: { path: '/api/repos', every: 1000 },
          board: { path: '/api/board', every: 1000 },
        },
        fetcher,
      });

      await poller.readAll(false);

      assert.deepStrictEqual(calls.sort(), ['/api/board', '/api/repos'], 'both paths');
      assert.strictEqual(Object.keys(poller.state.feeds).length, 2, 'both results');
    });

    test('live-page > createFeedPoller > uses the fresh path only when a refresh asks and the feed offers one', async () => {
      const { fetcher, calls } = fetcherOf([{}, {}, {}]);
      const poller = createFeedPoller({
        feeds: {
          board: { path: '/api/board', every: 1000, fresh: '/api/board?fresh=1' },
          brief: { path: '/api/brief', every: 1000 },
        },
        fetcher,
      });

      await poller.read('board', false);
      await poller.read('board', true);
      await poller.read('brief', true);

      assert.deepStrictEqual(calls, ['/api/board', '/api/board?fresh=1', '/api/brief'], 'a poll is the plain path, a refresh takes the bypass, and a feed without one keeps its path');
    });

    test('live-page > createFeedPoller > polls each feed on its own cadence until it is stopped', async (t) => {
      // The cadence IS what this case pins, so the clock is the runner's: on a
      // loaded machine a real sleep delivers too few ticks. Only setInterval is
      // faked, since the awaits below need real timers and microtasks to drain
      // each read.
      mock.timers.enable({ apis: ['setInterval'] });
      t.after(() => mock.timers.reset());

      const answers = [];
      const fetcher = async (path) => { answers.push(path); return {}; };
      const countOf = (path) => answers.filter((asked) => asked === path).length;
      const poller = createFeedPoller({
        feeds: {
          fast: { path: '/fast', every: 20 },
          slow: { path: '/slow', every: 200 },
        },
        fetcher,
      });

      await poller.start();
      assert.deepStrictEqual(answers.slice().sort(), ['/fast', '/slow'], 'the first pass reads both once');

      await poller.start();
      assert.strictEqual(answers.length, 2, 'starting twice does not read twice');

      // 100ms on the poller's clock: five fast cadences, and the slow feed's
      // has not come round even once
      mock.timers.tick(100);
      assert.strictEqual(countOf('/fast'), 6, 'the fast feed re-read on every one of its own cadences');
      assert.strictEqual(countOf('/slow'), 1, 'while the slow one has not come round yet');

      // 200ms in, the slow feed reads — once, on ITS cadence
      mock.timers.tick(100);
      assert.strictEqual(countOf('/slow'), 2, 'the slow feed reads when its own cadence lands');
      assert.strictEqual(countOf('/fast'), 11, 'and the fast one kept its own, unchanged');

      poller.stop();
      const after = answers.length;
      mock.timers.tick(10000);
      assert.strictEqual(answers.length, after, 'and a stopped poller reads nothing more');
    });

    test('live-page > createFeedPoller > a stop() during the first pass keeps the timers from ever arming', async () => {
      const answers = [];
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const fetcher = async (path) => { answers.push(path); await gate; return {}; };
      const poller = createFeedPoller({
        feeds: { only: { path: '/only', every: 10 } },
        fetcher,
      });

      const starting = poller.start();
      poller.stop();
      release();
      await starting;

      const after = answers.length;
      await delay(60);
      assert.strictEqual(answers.length, after, 'no interval fires after a stop that beat the first pass');
    });

    test('live-page > loading > says which read a section is waiting on, as text and never markup', async () => {
      const { call } = await clientPage({ modules });
      const markup = (message) => call(({ live }, given) => live.loading(given), message);

      const reading = await markup('reading the board…');
      assert.ok(reading.includes('spinner-border'), 'the theme spinner');
      assert.ok(reading.includes('reading the board…'), 'and the sentence naming the read');
      assert.ok(reading.includes('aria-live="polite"'), 'announced to a screen reader');

      const hostile = await markup('<img src=x onerror=1>');
      assert.ok(!hostile.includes('<img'), 'a message is text, never markup');
      assert.ok(hostile.includes('&lt;img src=x onerror=1&gt;'), 'shown as the text it is');
    });

    // The browser re-serializes what it parses (`<br/>` reads back as `<br>`), so
    // swap compares against what IT wrote, never against the DOM's own markup.
    test('live-page > swap > writes once and leaves an unchanged section alone, keeping a separate last write per section', async () => {
      const { call } = await clientPage({ html: '<div id="a"></div><div id="b"></div>', modules });
      const seen = await call(({ live }) => {
        const [$a, $b] = document.querySelectorAll('div');
        const first = live.swap($a, '<p>one<br/></p>');
        const $written = $a.firstChild;
        return {
          first,
          again: live.swap($a, '<p>one<br/></p>'),
          kept: $a.firstChild === $written,
          other: live.swap($b, '<p>one<br/></p>'),
          second: live.swap($a, '<p>two</p>'),
          html: [$a.innerHTML, $b.innerHTML],
        };
      });
      assert.deepStrictEqual(seen, { first: true, again: false, kept: true, other: true, second: true, html: ['<p>two</p>', '<p>one<br></p>'] });
    });

    test('live-page > createFeedPoller > pauses its cadence in a hidden tab, resumes with one immediate read, and lets go of the tab when it stops', async (t) => {
      const { call, page } = await clientPage({ modules });
      const reads = () => call(() => window.reads);
      const cover = async (covered, state) => {
        await covered.bringToFront();
        await t.waitFor(async () => assert.strictEqual(await call(() => window.heard.at(-1)), state), { timeout: SPAWN_TIMEOUT });
      };
      // A cadence no run waits out, so every read past the first is the tab's own doing
      await call(async ({ live }) => {
        window.reads = 0;
        window.armed = new Set();
        const { setInterval: arm, clearInterval: disarm } = window;
        window.setInterval = (...args) => { const id = arm(...args); window.armed.add(id); return id; };
        window.clearInterval = (id) => { window.armed.delete(id); disarm(id); };
        window.poller = live.createFeedPoller({ feeds: { board: { path: '/board', every: 3600000 } }, fetcher: async () => { window.reads += 1; } });
        await window.poller.start();
        window.heard = [];
        document.addEventListener('visibilitychange', () => window.heard.push(document.visibilityState));
      });
      const cadence = () => call(() => window.armed.size);
      assert.deepStrictEqual([await reads(), await cadence()], [1, 1], 'the first pass reads once, and a visible tab keeps its cadence');

      const other = await page.browserContext().newPage();
      await cover(other, 'hidden');
      assert.deepStrictEqual([await reads(), await cadence()], [1, 0], 'a covered tab reads nothing, however long it stays covered');

      await cover(page, 'visible');
      assert.deepStrictEqual([await reads(), await cadence()], [2, 1], 'coming back reads ONCE, immediately, and the cadence runs again from there');

      await call(() => window.poller.stop());
      await cover(other, 'hidden');
      await cover(page, 'visible');
      assert.deepStrictEqual([await reads(), await cadence()], [2, 0], 'and a stopped one leaves nothing listening');
    });
  }
});
