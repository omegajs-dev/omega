/**
 * A finished page leaves the loading state (`core/js/core/complete.js`) on the next frame, or on
 * a timer where no frame comes, as in a headless Chrome whose display sleeps. The frame arrives,
 * never arrives, or arrives late, and the state clears exactly once in all three. A tab behind
 * another one is the real page no frame comes to, until it is brought to the front.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { buildWith, miniData } = require('../lib/build.js');
const { CORE_DIR } = require('../lib/web-target.js');

const ENTRY = path.join(CORE_DIR, 'js', 'core', 'complete.js');
const PAGE = path.join(__dirname, '..', 'lib', 'page', 'loading-complete.js');

// The module's own FRAMELESS_CLEAR_DELAY, written out rather than read off the
// source: a change to the delay lands here as a failing case, deliberately.
const FRAMELESS_CLEAR_DELAY = 100;

// The state the root layout renders, and the one a finished page is in: the busy
// flag has its one home on the <body>, and the <html> never carries it.
const LOADING = { loading: 'true', bodyBusy: 'true', htmlBusy: null };
const DONE = { loading: null, bodyBusy: 'false', htmlBusy: null };

/** A parsed page still in the loading state, the completion module loaded and not run. */
async function loadingPage() {
  const opened = await casePage({ html: '<html data-page-loading="true"><body aria-busy="true"></body></html>' });
  await opened.load({ complete: ENTRY, state: PAGE });
  return opened;
}

/** The same page in a tab behind another, where no frame is drawn. */
async function framelessPage() {
  const opened = await loadingPage();
  const front = await opened.page.browserContext().newPage();
  await front.bringToFront();
  assert.strictEqual(await opened.call(() => document.visibilityState), 'hidden', 'precondition: the page is behind the other tab');
  return opened;
}

/**
 * The opening tag of one element in a rendered page.
 *
 * @param {string} html - The rendered page.
 * @param {string} name - The tag name.
 * @returns {string} The tag, `<name` through its closing `>`.
 */
function openingTag(html, name) {
  const match = html.match(new RegExp(`<${name}\\b[^>]*>`));
  assert.ok(match, `the page renders a <${name}>`);

  return match[0];
}

describe('page-loading-complete', () => {
  // The root layout's two tags as a build renders them: the loading state on the
  // <html>, the busy flag on the <body> only.
  test('the root layout renders the busy flag on the body, the loading state on the html', async () => {
    const pages = await buildWith(miniData, {}, 'page-loading-test');

    for (const url of ['/', '/signup']) {
      const html = pages.get(url);
      assert.ok(html, `${url} built`);

      const htmlTag = openingTag(html, 'html');
      const bodyTag = openingTag(html, 'body');

      assert.match(htmlTag, /\sdata-page-loading="true"/, `${url}: the <html> starts in the loading state`);
      assert.ok(!/\saria-busy=/.test(htmlTag), `${url}: the <html> carries no aria-busy`);
      assert.match(bodyTag, /\saria-busy="true"/, `${url}: the <body> starts busy`);
    }
  });

  test('the page-loading state clears even when no frame ever fires', async () => {
    const { call } = await framelessPage();

    // One timer due just before the module's own and one just after: a page runs
    // its timers in the order they come due, however late it gets to them.
    const seen = await call(async ({ complete, state }, delay) => {
      const at = (ms) => new Promise((resolve) => { setTimeout(() => resolve(state.read()), ms); });
      const before = at(delay - 1);
      complete.default();
      const after = at(delay + 1);
      return { before: await before, after: await after };
    }, FRAMELESS_CLEAR_DELAY);

    assert.deepStrictEqual(seen.before, LOADING, 'nothing clears the state in the frame window');
    assert.deepStrictEqual(seen.after, DONE, 'the timer cleared the state the frame never did');
  });

  test('on a drawing renderer the FRAME clears the state, well before the timer', async (t) => {
    const { call } = await loadingPage();

    // Both reads are in the one frame, either side of the module's own callback. A loaded
    // machine can draw so late that the timer wins, so it runs until a frame came first.
    const seen = await t.waitFor(async () => {
      const drawn = await call(async ({ complete, state }, delay) => {
        state.setLoading();
        const inFrame = () => new Promise((resolve) => { requestAnimationFrame(() => resolve(state.read())); });
        const before = inFrame();
        complete.default();
        const after = inFrame();
        const answer = { before: await before, after: await after };

        // Back in the loading state, so a timer that cleared a second time would show.
        state.setLoading();
        await new Promise((resolve) => { setTimeout(resolve, delay); });
        return { ...answer, pastTimer: state.read() };
      }, FRAMELESS_CLEAR_DELAY);
      assert.deepStrictEqual(drawn.before, LOADING, 'the frame came before the timer');
      return drawn;
    }, { timeout: SPAWN_TIMEOUT });

    assert.deepStrictEqual(seen.after, DONE, 'the paint boundary is what cleared it, not the fallback');
    assert.deepStrictEqual(seen.pastTimer, LOADING, 'the timer behind it is a no-op');
  });

  test('a frame that arrives after the timer is a no-op, not a second clear', async () => {
    const { call, page } = await framelessPage();

    const timed = await call(async ({ complete, state }, delay) => {
      complete.default();
      await new Promise((resolve) => { setTimeout(resolve, delay + 1); });
      const answer = state.read();
      // Back in the loading state, so a late frame that cleared it again would show.
      state.setLoading();
      return answer;
    }, FRAMELESS_CLEAR_DELAY);
    assert.deepStrictEqual(timed, DONE, 'the timer went first');

    // The display wakes: the frame the module asked for finally runs, ahead of this one.
    await page.bringToFront();
    const late = await call(({ state }) => new Promise((resolve) => { requestAnimationFrame(() => resolve(state.read())); }));

    assert.deepStrictEqual(late, LOADING, 'and the late frame clears nothing a second time');
  });
});
