/**
 * The OAuth flow module (`core/js/libs/auth/oauth.js`): the popup-vs-redirect
 * decision and the return leg of a redirect sign-in.
 *
 * Development uses the redirect too, since `omega dev` proxies the auth emulator
 * under the site's own origin. And a return with no result after a redirect we
 * started is LOUD, not a silent empty form. The redirect is the real SDK's, with
 * Google's answers on the routes.
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { brandPage } = require('../lib/brand-page.js');
const { googleAuth, AUTH, CLOUD } = require('../lib/google-auth.js');
const { CORE_DIR } = require('../lib/web-target.js');

const MODULES = {
  oauth: path.join(CORE_DIR, 'js', 'libs', 'auth', 'oauth.js'),
  forms: require.resolve('@omega.js/client/modules/form-manager.js'),
  visit: path.join(__dirname, '..', 'lib', 'page', 'auth.js'),
};

// The tab's one-shot marker of a redirect it left for.
const PENDING = 'omega:authRedirectPending';

/** Open one auth page of a site in `environment`. */
const openPage = ({ environment, href = 'https://brand.test/signin', routes = {} }) => (
  brandPage({ url: href, routes, modules: MODULES, config: { ...PAGE_CONFIG, environment } }));

/** Whether a sign-in from this page would open a popup. */
async function usesPopup(options) {
  const { call } = await openPage(options);
  return call(({ oauth }) => oauth.shouldUseAuthPopup());
}

/** The same of a sign-in page held in another page's iframe. */
async function framedUsesPopup(environment) {
  const { call } = await openPage({ environment, href: 'https://brand.test/embed', routes: { 'GET /signin': { body: '' } } });

  // The door loads modules into the main frame only, so the function's own text
  // runs in the iframe: it reads nothing but that window.
  return call(async ({ oauth }) => {
    const $frame = document.createElement('iframe');
    $frame.src = '/signin';
    const loaded = new Promise((resolve) => { $frame.addEventListener('load', resolve); });
    document.body.append($frame);
    await loaded;
    return $frame.contentWindow.eval(`(${oauth.shouldUseAuthPopup})()`);
  });
}

/** Open /signin in production with Firebase booted, its form on screen, this tab's sessionStorage seeded. */
async function openSignin({ session = {}, routes = {} } = {}) {
  const page = await brandPage({
    url: 'https://brand.test/signin',
    html: '<html data-page-path="/signin"><body><form id="auth-form"></form></body></html>',
    routes: { ...googleAuth(), ...routes },
    modules: MODULES,
  });
  await page.call(async ({ visit, omega, forms }, config, seed) => {
    Object.entries(seed).forEach(([key, value]) => sessionStorage.setItem(key, value));
    await visit.boot(config);
    // What forms.js hands every flow of the page.
    window.__ctx = { formManager: new forms.FormManager(omega, '#auth-form', { autoReady: false }), useAuthPopup: false };
  }, { ...PAGE_CONFIG, environment: 'production', cloud: CLOUD }, session);

  return {
    ...page,
    /** What the visitor was shown and what was reported, and whether the tab still holds its marker. */
    look: () => page.call(({ visit }, key) => ({
      shown: visit.notifications().map(({ message }) => message),
      reported: visit.watched.reports.map(({ message }) => message),
      pending: sessionStorage.getItem(key) !== null,
    }), PENDING),
  };
}

describe('auth-oauth', () => {
  test('oauth: development runs the redirect flow too: the dev server proxies the emulator same-origin', async () => {
    assert.strictEqual(await usesPopup({ environment: 'development' }), false);
  });

  test('oauth: ?authPopup=true still forces the popup in development', async () => {
    assert.strictEqual(await usesPopup({ environment: 'development', href: 'https://localhost:4000/signin?authPopup=true' }), true);
  });

  test('oauth: an iframed development auth page still uses the popup', async () => {
    assert.strictEqual(await framedUsesPopup('development'), true);
  });

  test('oauth: production defaults to the redirect flow', async () => {
    assert.strictEqual(await usesPopup({ environment: 'production' }), false);
  });

  test('oauth: ?authPopup=true forces the popup in production', async () => {
    assert.strictEqual(await usesPopup({ environment: 'production', href: 'https://brand.test/signin?authPopup=true' }), true);
  });

  test('oauth: an iframed auth page uses the popup', async () => {
    assert.strictEqual(await framedUsesPopup('production'), true);
  });

  test('oauth: starting a redirect marks the tab as pending', async (t) => {
    const { call, requests, look } = await openSignin();

    // Never awaited: a redirect that leaves the page never answers it.
    await call(({ oauth }) => { oauth.signInWithProvider(window.__ctx, 'google.com'); });
    await t.waitFor(() => assert.strictEqual(requests(AUTH.handler).length, 1, 'the tab leaves for the provider'), { timeout: SPAWN_TIMEOUT });

    assert.strictEqual(requests(AUTH.handler)[0].query.providerId, 'google.com');
    assert.strictEqual((await look()).pending, true, 'the pending marker is written before the navigation');
  });

  test('oauth: returning from a redirect with no result shows an error and reports it', async () => {
    const { call, look } = await openSignin({ session: { [PENDING]: '1' } });

    const handled = await call(({ oauth }) => oauth.handleRedirectResult(window.__ctx));

    assert.strictEqual(handled, false, 'no redirect result was processed');
    assert.deepStrictEqual(await look(), {
      shown: ['Sign-in did not complete. Please try again.'],
      reported: ['OAuth redirect returned no result'],
      pending: false,
    }, 'the visitor is told, the report goes out, and the marker is one-shot');
  });

  test('oauth: a rejected redirect clears the pending marker: no stale error next load', async () => {
    const { call, look, requests } = await openSignin({ routes: { [AUTH.project]: { abort: true } } });

    const rejected = await call(({ oauth }) => oauth.signInWithProvider(window.__ctx, 'google.com').then(() => null, (error) => error.code));

    assert.strictEqual(rejected, 'auth/network-request-failed');
    assert.deepStrictEqual(requests(AUTH.handler), [], 'precondition: the tab never left');
    assert.strictEqual((await look()).pending, false, 'a redirect that never left the page is not pending');
  });

  test('oauth: a plain page load with no redirect pending stays quiet', async () => {
    const { call, look } = await openSignin();

    const handled = await call(({ oauth }) => oauth.handleRedirectResult(window.__ctx));

    assert.strictEqual(handled, false);
    assert.deepStrictEqual(await look(), { shown: [], reported: [], pending: false });
  });
});
