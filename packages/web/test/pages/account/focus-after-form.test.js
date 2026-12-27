/**
 * Where the keyboard goes on once a form of the account page has taken itself away: a data
 * request sent or withdrawn, an account disconnected. The words that took the form's place get
 * the focus, or a keyboard starts again at the top of the page.
 *
 * The real sections over their own markup, the backend's answers on the routes.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { accountPage, connectionsPage, sectionModule } = require('../../lib/account-page.js');
const { accountSection } = require('../../lib/account-markup.js');

const wait = { timeout: SPAWN_TIMEOUT };

// The one style rule the sections show and hide by
const HIDES = { content: '.d-none { display: none !important; }' };

const PENDING = { id: 'r1', status: 'pending', metadata: { created: { timestamp: '2026-03-05T12:00:00.000Z' } } };

/** The data request section of a person with this request, open; one that is sent is answered once `arrived` is. */
async function dataRequest(request, arrived = Promise.resolve()) {
  const opened = await accountPage({
    html: await accountSection('data-request'),
    modules: { section: sectionModule('data-request') },
    routes: {
      'GET /omega/user/data-request': { json: { request } },
      'POST /omega/user/data-request': async () => { await arrived; return { json: { request: PENDING } }; },
      'DELETE /omega/user/data-request': { json: { success: true } },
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
    const { page } = await dataRequest(null, arrived);
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<a href="#" id="elsewhere">Elsewhere</a>'));

    await send(page);
    await page.waitForSelector('#data-request-form[data-form-state="submitting"]', wait);
    await page.focus('#elsewhere');
    arrive();

    await page.waitForSelector('#data-request-form[data-form-state="submitted"]', wait);
    assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'elsewhere');
  });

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
