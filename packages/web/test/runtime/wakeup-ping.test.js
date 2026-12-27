/**
 * Every page whose first user action is a backend call warms it on load, with the ping
 * `omega.request(WAKEUP_ROUTE, { wakeup: true })` (docs/client/index.md § The wakeup
 * ping): a cold function would otherwise cost its whole start on the button.
 *
 * Each case runs the real page module in a page whose sign-in has not settled, and reads
 * the ping off the wire: one that waited for auth would never be sent.
 *
 * /pricing and /payment/checkout keep their pins in their own suites
 * (pages/pricing/switch-cta.test.js, pages/checkout/paint.test.js).
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG } = require('@omega.js/web/test');
const path = require('node:path');

const { WAKEUP_ROUTE } = require('@omega.js/client/modules/request.js');
const { brandPage } = require('../lib/brand-page.js');
const { CORE_DIR, BASE_THEME } = require('../lib/web-target.js');

// Every module under test by the name its case asks for, so the suite builds one bundle.
const page = (...parts) => path.join(CORE_DIR, 'js', 'pages', ...parts, 'index.js');
const MODULES = {
  signup: page('signup'),
  signin: page('signin'),
  account: page('dashboard', 'account'),
  token: page('token'),
  callback: page('connections', 'callback'),
  feedback: page('feedback'),
  preferences: page('portal', 'email-preferences'),
  download: page('download'),
  newsletter: path.join(BASE_THEME, '_sections', 'marketing', 'newsletter-cta', 'section.js'),
};

// The address of the case's own last request.
const AFTER = '/after';

// The elements the page writes to on a link with no address in it.
const PREFERENCES = ['description', 'error', 'error-message'].map((id) => `<p id="email-preferences-${id}"></p>`).join('');
const NOTIFY_ME = '<form id="mobile-email" class="mobile-email-form"><input name="email"><button type="submit">Notify me</button></form>';
const NEWSLETTER = '<section><form class="newsletter-form"><input name="email"><button type="submit">Subscribe</button></form></section>';

/**
 * A page of the brand, the client initialized, its sign-in still open, every
 * module loaded and none run.
 * @param {string} [html] - the markup the page needs to get as far as its ping
 * @returns {Promise<object>} what `casePage` hands back
 */
async function unsettledPage(html = '') {
  const opened = await brandPage({ html, routes: { [WAKEUP_ROUTE]: { json: {} }, [AFTER]: { json: {} } }, modules: MODULES });
  // Nobody has said yet who is signed in: no state lands, and every listener waits.
  await opened.call(async ({ omega }, config) => {
    omega.auth._handleAuthStateChange = async () => {};
    await omega.initialize(config);
  }, PAGE_CONFIG);

  return opened;
}

/**
 * Run one page module the way the boot runtime does, until it has nothing left
 * to do but wait.
 * @param {string} name - its key in MODULES
 * @param {string} [html]
 * @returns {Promise<object>} what `casePage` hands back
 */
async function bootPage(name, html) {
  const opened = await unsettledPage(html);
  await opened.call(async ({ omega, ...loaded }, key) => {
    const { getUser } = omega.auth;
    // A start that asks for the person ends only once there is one
    const asks = new Promise((resolve) => {
      omega.auth.getUser = () => {
        resolve();
        return getUser.call(omega.auth);
      };
    });
    await Promise.race([loaded[key].default({ omega, options: {} }), asks]);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }, name);

  return opened;
}

/** Everything the page has sent so far: a request of the case's own goes out last, and its answer says the rest are in. */
async function sentBy({ call, requests }) {
  await call(async (_, route) => { await fetch(route); }, AFTER);

  return requests()
    .filter((request) => request.path !== AFTER)
    .map(({ method, path: route, query, headers, body }) => ({ method, route, query, authorization: headers.authorization, body }));
}

/** The one shape every site must have: one ping, aimed at the one route, and nothing else on the wire. */
async function assertWakeup(opened, where) {
  assert.deepStrictEqual(await sentBy(opened), [
    { method: 'GET', route: WAKEUP_ROUTE, query: { wakeup: 'true' }, authorization: undefined, body: undefined },
  ], `${where} fires it exactly once, at the one route every wakeup names, with no auth and no body`);
}

describe('wakeup-ping', () => {
  test('/signup warms the backend on load, before it boots the form', async () => {
    await assertWakeup(await bootPage('signup'), '/signup');
  });

  test('/signin warms the backend on load', async () => {
    await assertWakeup(await bootPage('signin'), '/signin');
  });

  test('the account dashboard warms the backend on load', async () => {
    await assertWakeup(await bootPage('account'), '/account');
  });

  test('/token warms the backend before it waits for auth', async () => {
    // This page's POST cannot go out until auth settles, so it is not beside the ping.
    await assertWakeup(await bootPage('token'), '/token');
  });

  test('/connections/callback warms the backend before it waits for auth', async () => {
    // The tokenize POST is still behind the auth settle.
    await assertWakeup(await bootPage('callback'), '/connections/callback');
  });

  test('/feedback warms the backend on load', async () => {
    await assertWakeup(await bootPage('feedback', '<form id="feedback-form"></form>'), '/feedback');
  });

  test('the email-preferences portal warms the backend on load', async () => {
    await assertWakeup(await bootPage('preferences', PREFERENCES), '/portal/email-preferences');
  });

  test('/download warms the backend where its notify-me form renders, and only there', async () => {
    await assertWakeup(await bootPage('download', NOTIFY_ME), '/download with the form');

    const withoutForm = await bootPage('download');
    assert.deepStrictEqual(await sentBy(withoutForm), [], 'a visitor on a platform that ships gets no ping: there is no form to submit');
  });

  test('the newsletter band warms the backend on first focus, never on load', async () => {
    // The band rides most pages, so this one is deliberately NOT a load-time
    // ping: a passive visitor scrolling past would warm a function they are never
    // going to POST to. The focus is the intent.
    const opened = await unsettledPage(NEWSLETTER);
    await opened.call(({ newsletter, omega }) => { newsletter.default(document.querySelector('section'), { omega, options: {} }); });

    assert.deepStrictEqual(await sentBy(opened), [], 'nothing is warmed for a visitor who only scrolled past');

    await opened.page.focus('input');

    await assertWakeup(opened, 'the newsletter band');
  });
});
