/**
 * A no reaches a page of the site that is recording, wherever it was said: in another tab, or on
 * the page the visitor went to before Back brought this one out of Chrome's cache as they left it.
 * Every page runs the scripts the site ships, with the real banner, record and SDK.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { sitePage } = require('../lib/running-page.js');

const ENVELOPE = 'https://o1.ingest.sentry.io/api/1/envelope/';
const OTHER = 'https://brand.test/other';

// Where a visitor is recorded until they say no
const ZONE = 'America/New_York';

// What each page of the brand is set to: the cookie box is on, and every visit is recorded
const SETTINGS = {
  environment: 'production',
  backend: false,
  consent: { enabled: true },
  monitoring: { providers: { sentry: { dsn: 'https://key@o1.ingest.sentry.io/1', tracesSampleRate: 0, replaysSessionSampleRate: 1, replaysOnErrorSampleRate: 1 } } },
};

// Neither a driven browser nor a recording packed by a worker is what a case can read
const BODY = `<p>Account</p><script>
  Object.defineProperty(navigator, 'webdriver', { value: false });
  delete window.Worker;
  Object.assign(window.OMEGA_BUILD_JSON.config, ${JSON.stringify(SETTINGS)});
</script>`;

// The one text of a page that a recording may show, so it can be looked for in what is sent
const AFTER = 'Shown after the no';

/** A visitor's page that is being recorded, beside another one of the site to go to. */
async function recordedPage(t) {
  const [site, other] = [await sitePage({ body: BODY }), await sitePage({ body: BODY, address: '/other' })];
  const opened = await casePage({
    timeZone: ZONE,
    html: site.html,
    routes: {
      ...site.routes,
      '/other': { body: `<!doctype html>\n${other.html}` },
      // The picture on the tab that opens the cookie settings
      '/assets/icons/solid/cookie-bite.svg': { body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"/>', headers: { 'content-type': 'image/svg+xml' } },
    },
  });
  await t.waitFor(async () => {
    assert.strictEqual(await opened.page.evaluate(() => window.Sentry?.getReplay()?.getRecordingMode() ?? null), 'session');
  }, { timeout: SPAWN_TIMEOUT });

  return opened;
}

/** Turn every cookie off in the settings of a page, as a visitor does. */
async function sayNo(page) {
  for (const name of ['tab', 'customize', 'accept-none']) await page.locator(`.omega-consent__${name}`).click();
}

/** Show a text on the page once the no is there, and answer each part of a recording that holds it. */
async function sentAfter(t, { page, clock, requests }) {
  await t.waitFor(async () => {
    assert.strictEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('_manager')).trackingConsent?.analytics), false);
  }, { timeout: SPAWN_TIMEOUT });
  await page.evaluate(async (text) => {
    // What the browser had to tell this page is told
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    const $text = Object.assign(document.createElement('p'), { textContent: text });
    $text.dataset.sentryUnmask = '';
    document.body.append($text);
  }, AFTER);

  // Past the 5 seconds Sentry waits before it sends what was recorded
  await clock.pause();
  await clock.advance(6000);
  // Asked for after a part would have been sent, so that part is in by its answer
  await page.evaluate(async (address) => { await fetch(address); }, OTHER);
  return requests(ENVELOPE).filter(({ body }) => body.includes(AFTER)).length;
}

describe('monitoring-recording', () => {
  test('a no in another tab ends the recording of this one', async (t) => {
    const opened = await recordedPage(t);
    const tab = await opened.page.browserContext().newPage();
    await tab.emulateTimezone(ZONE);
    await tab.goto(OTHER);
    await sayNo(tab);
    await tab.close();
    await opened.page.bringToFront();

    assert.strictEqual(await sentAfter(t, opened), 0);
  });

  test('a no on the next page ends the recording of this one when Back brings it back', async (t) => {
    const opened = await recordedPage(t);
    const { page } = opened;
    await page.evaluate(() => { window.kept = true; });
    await page.goto(OTHER);
    await sayNo(page);
    await page.evaluate(() => { history.back(); });
    await t.waitFor(async () => assert.strictEqual(await page.evaluate(() => window.kept), true, 'Chrome kept the page as it was left'), { timeout: SPAWN_TIMEOUT });

    assert.strictEqual(await sentAfter(t, opened), 0);
  });
});
