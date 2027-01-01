/**
 * Where the keyboard goes on once a form of the account page has taken itself away: a data
 * request sent or withdrawn, an account disconnected. The words that took the form's place get
 * the focus, or a keyboard starts again at the top of the page. What those words promise of a data
 * request, and the one form that has the browser save a file instead, the download of the data.
 *
 * The real sections over their own markup, the backend's answers on the routes.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { describe, test, happensWithin, mkTmp, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { accountPage, connectionsPage, sectionModule } = require('../../lib/account-page.js');
const { accountSection } = require('../../lib/account-markup.js');

const wait = { timeout: SPAWN_TIMEOUT };

// The one style rule the sections show and hide by
const HIDES = { content: '.d-none { display: none !important; }' };

const PENDING = { id: 'r1', status: 'pending', metadata: { created: { timestamp: '2026-03-05T12:00:00.000Z' } } };

/** The data request section of a person with this request, open; one that is sent is answered once `arrived` is, and `routes` are answers beside those. */
async function dataRequest(request, { arrived = Promise.resolve(), routes = {} } = {}) {
  const opened = await accountPage({
    html: await accountSection('data-request'),
    modules: { section: sectionModule('data-request') },
    routes: {
      'GET /omega/user/data-request': { json: { request } },
      'POST /omega/user/data-request': async () => { await arrived; return { json: { request: PENDING } }; },
      'DELETE /omega/user/data-request': { json: { success: true } },
      ...routes,
    },
  });
  await opened.page.addStyleTag(HIDES);
  await opened.call(async ({ account, section }) => {
    await section.init();
    await section.loadData(account.signedIn({}), null);
    await section.onShow();
  });

  return opened;
}

/** Press a form's button by keyboard, once the form takes a press. */
async function press(page, form, button = 'button[type="submit"]') {
  await page.waitForSelector(`${form}[data-form-state="ready"]`, wait);
  await page.focus(`${form} ${button}`);
  await page.keyboard.press('Enter');
}

const focusIsOn = (t, page, id) => t.waitFor(async () => assert.strictEqual(await page.evaluate(() => document.activeElement.id), id), wait);

describe('account-focus-after-form', () => {
  /** Tick both boxes, and press the button that sends the request. */
  async function send(page) {
    await page.click('#data-request-confirm-checkbox');
    await page.click('#data-request-deletion-checkbox');
    await press(page, '#data-request-form');
  }

  test('a data request that was sent: the focus is on what the section says of it', async (t) => {
    const { page } = await dataRequest(null);

    await send(page);

    await page.waitForSelector('#data-request-form[data-form-state="submitted"]', wait);
    await focusIsOn(t, page, 'data-request-status-title');
  });

  test('a data request that was sent, by a person who went on to something else meanwhile: the focus stays there', async () => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { page } = await dataRequest(null, { arrived });
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<a href="#" id="elsewhere">Elsewhere</a>'));

    await send(page);
    await page.waitForSelector('#data-request-form[data-form-state="submitting"]', wait);
    await page.focus('#elsewhere');
    arrive();

    await page.waitForSelector('#data-request-form[data-form-state="submitted"]', wait);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'elsewhere');
  });

  for (const [what, request, ask] of [
    ['that waits', PENDING, async () => {}],
    ['that was just sent', null, send],
  ]) {
    test(`a data request ${what} says when it was sent and that a mail comes, and names no day for the copy`, async (t) => {
      const { page } = await dataRequest(request);

      await ask(page);

      const says = await t.waitFor(async () => {
        const text = await page.$eval('#data-request-status-message', ($message) => $message.innerText.trim());
        assert.notStrictEqual(text, '');

        return text;
      }, wait);
      const [, day] = says.match(/^Your data request was submitted on (.+?)\. This can take up to the longest time the law allows\. We mail you when your copy is ready\.$/) ?? [];
      assert.strictEqual(day, await page.evaluate((at) => new Date(at).toLocaleDateString(), PENDING.metadata.created.timestamp), says);
      const notices = await page.$$eval('body > .alert', ($all) => $all.map(($one) => $one.textContent));
      assert.deepStrictEqual(notices.filter((notice) => /\d/.test(notice.replace(day, ''))), []);
    });
  }

  test('a data request that was withdrawn: the focus is on the words that offer to make one', async (t) => {
    const { page } = await dataRequest(PENDING);

    await press(page, '#data-request-cancel-form');

    await page.waitForSelector('#data-request-status', { hidden: true, ...wait });
    await focusIsOn(t, page, 'data-request-form-trigger');
  });

  test('an account that was disconnected: the focus is on the card that offers to connect one', async (t) => {
    const linked = { type: 'oauth2', token: { access_token: 'a' }, identity: { id: 'sub-alpha', name: 'Alpha Channel' } };
    const { page } = await connectionsPage({ google: { enabled: true, name: 'Google', logo: 'google', description: 'Connect your Google account' } }, {
      stored: { connections: { google: { 'sub-alpha': linked } } },
      routes: { 'DELETE /omega/user/connections': { json: { success: true } } },
    });
    await page.addStyleTag(HIDES);
    page.on('dialog', (dialog) => dialog.accept());

    await press(page, '#connection-form-google-sub-alpha', 'button[data-action="disconnect"]');

    await page.waitForSelector('#connection-google-sub-alpha', { hidden: true, ...wait });
    await focusIsOn(t, page, 'google-connection-description');
  });
});

describe('the download of a person\'s data', () => {
  const READY = { ...PENDING, id: 'r2', status: 'completed' };
  const DOWNLOAD = 'GET /omega/user/data-request/download';
  const FORM = '#data-request-download-form';
  const FILE = 'https://storage.test/ada/r2.json';
  const ANSWER = { json: { request: READY, url: `${FILE}?signature=of-the-case` } };

  // The file as the storage hands it out: to be saved, under a name of its own
  const NAME = 'my-data-2026-03-05.json';
  const DATA = JSON.stringify({ essays: [{ id: 'a', title: 'Bees' }] });
  const stored = { [`GET ${FILE}`]: { body: DATA, headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${NAME}"` } } };

  test('has the browser save the file behind the link, and the form says that it is done', async (t) => {
    const folder = mkTmp('omega-data-');
    const { page, requests } = await dataRequest(READY, { routes: { [DOWNLOAD]: ANSWER, ...stored } });
    const chrome = await page.createCDPSession();
    await chrome.send('Browser.setDownloadBehavior', { behavior: 'allow', browserContextId: page.browserContext().id, downloadPath: folder });

    await press(page, FORM);

    await t.waitFor(() => assert.strictEqual(requests(DOWNLOAD).length, 1), wait);
    await page.waitForSelector(`${FORM}:not([data-form-state="submitting"])`, wait);
    assert.strictEqual(await page.$eval(`${FORM} .button-text`, ($text) => $text.textContent), 'Downloaded!');
    await t.waitFor(() => assert.strictEqual(jetpack.read(path.join(folder, NAME)), DATA), wait);
  });

  test('opens nothing when somebody else has signed in before the link came', async (t) => {
    const { promise: arrived, resolve: arrive } = Promise.withResolvers();
    const { page, call, requests } = await dataRequest(READY, { routes: { [DOWNLOAD]: async () => { await arrived; return ANSWER; }, ...stored } });

    await press(page, FORM);
    await t.waitFor(() => assert.strictEqual(requests(DOWNLOAD).length, 1), wait);
    await call(({ account }) => { account.signedIn({}, { uid: 'u2' }); });
    arrive();
    await page.waitForSelector(`${FORM}:not([data-form-state="submitting"])`, wait);

    assert.strictEqual(await happensWithin(t, () => assert.notDeepStrictEqual(requests(`GET ${FILE}`), []), { timeout: 750, interval: 50 }), false);
  });
});
