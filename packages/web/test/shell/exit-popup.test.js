/**
 * The exit popup beside the browser's question about notifications: the question takes the
 * pointer to the top of the window, or the focus out of it, and neither is a person leaving. So
 * the popup stays closed while the question stands, and is still there for a real leaving after.
 *
 * The popup's own module runs over the popup of a built page, with the real Bootstrap and client.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const cheerio = require('cheerio');
const { describe, test, before, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { brandPage } = require('../lib/brand-page.js');
const { buildWith, miniData } = require('../lib/build.js');
const { CLOUD } = require('../lib/google-auth.js');
const { CORE_DIR, THEMES_DIR } = require('../lib/web-target.js');

const wait = { timeout: SPAWN_TIMEOUT };

const CONFIG = {
  ...PAGE_CONFIG,
  environment: 'production',
  cloud: CLOUD,
  serviceWorker: { enabled: true },
  pushNotifications: { enabled: true, config: { autoRequest: 0 } },
};

// What the browser tells a page as the person leaves it: a headless one has no pointer to lead
// out of its window, and no other window for the focus to go to.
const LEAVINGS = {
  'the window loses the focus': () => { window.dispatchEvent(new Event('blur')); },
  'the pointer leaves at the top': () => { document.dispatchEvent(new MouseEvent('mouseleave', { clientY: 0 })); },
};

// The popup as a page ships it, built once for every case.
let popup;

/** A page whose popup is due, each question about notifications standing until the case answers it. */
async function visit() {
  const opened = await brandPage({
    html: popup,
    routes: { '/service-worker.js': { body: '' } },
    config: CONFIG,
    modules: {
      theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'),
      question: require.resolve('../../dist/vendor/devkit/test/push-question.js'),
      exitPopup: path.join(CORE_DIR, 'js', 'core', 'exit-popup.js'),
    },
  });
  await opened.call(async ({ omega, question, exitPopup }) => {
    question.standIn({ says: null });
    exitPopup.createExitPopup(omega);
    // Its listeners go on once the document is there
    await omega.dom.ready();
  });
  return opened;
}

/** Have the page ask about notifications, and wait until the question stands. */
async function ask(t, { call }) {
  await call(({ omega }) => { window.__asking = omega.notifications.ask(); });
  await t.waitFor(async () => assert.strictEqual(await call(({ question }) => question.timesAsked()), 1), wait);
}

const isOpen = ({ call }) => call(() => document.getElementById('modal-exit-popup').classList.contains('show'));
const opens = (t, opened) => t.waitFor(async () => assert.strictEqual(await isOpen(opened), true), wait);

describe('exit-popup', () => {
  before(async () => {
    const $ = cheerio.load((await buildWith(miniData, {}, 'exit-popup')).get('/'));
    const $popup = $('#modal-exit-popup');
    $popup.find('img').remove();
    popup = $.html($popup);
  });

  for (const [named, leave] of Object.entries(LEAVINGS)) {
    test(`exit popup: while the question about notifications stands and ${named}, it stays closed and is not used up`, async (t) => {
      const opened = await visit();
      await ask(t, opened);

      await opened.call(leave);

      assert.strictEqual(await isOpen(opened), false);
      assert.strictEqual(await opened.call(({ omega }) => omega.storage.get('exitPopup.timestamp') ?? null), null);
    });

    test(`exit popup: with no question it opens when ${named}`, async (t) => {
      const opened = await visit();

      await opened.call(leave);

      await opens(t, opened);
    });
  }

  test('exit popup: once the question is answered, it opens the next time the window loses the focus', async (t) => {
    const opened = await visit();
    const leave = LEAVINGS['the window loses the focus'];
    await ask(t, opened);
    await opened.call(leave);

    await opened.call(async ({ question }) => {
      question.answer('default');
      await window.__asking;
    });
    await opened.call(leave);

    await opens(t, opened);
  });
});
