/**
 * The failed-delete orphan backstop (`core/js/libs/auth/orphan.js`):
 * `libs/auth/oauth.js` MARKS the uid when the reversal's .delete() fails,
 * `core/auth.js` RETRIES it on a later visit, and `libs/auth/forms.js` CLEARS the
 * marker the moment a signup captures consent.
 *
 * The marker is the whole false-positive gate: every account is consent-less for
 * the seconds before its /user/signup post lands, so only the browser that failed
 * the delete can tell an orphan. The delete here is the real SDK's, Google's
 * answer to it on the route.
 */
const assert = require('node:assert/strict');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { arrived } = require('../lib/arrived.js');
const { brandPage } = require('../lib/brand-page.js');
const { googleAuth, AUTH, CLOUD } = require('../lib/google-auth.js');
const { CORE_DIR } = require('../lib/web-target.js');

const MODULES = {
  policy: path.join(CORE_DIR, 'js', 'core', 'auth.js'),
  oauth: path.join(CORE_DIR, 'js', 'libs', 'auth', 'oauth.js'),
  pages: path.join(CORE_DIR, 'js', 'libs', 'auth', 'index.js'),
  forms: require.resolve('@omega.js/client/modules/form-manager.js'),
  visit: path.join(__dirname, '..', 'lib', 'page', 'auth.js'),
};

const SIGNUP = 'POST /omega/user/signup';

// A live orphan as the listener sees it: signed in, and consent-less because the
// account was never signed up for.
const ORPHAN_UID = 'orphan-uid';
const CONSENTLESS_ACCOUNT = { flags: { signupProcessed: false }, consent: {} };
const MARKED_AT = 1756600000000;
const MARKED = { temporary: { orphanedAccount: { [ORPHAN_UID]: MARKED_AT } } };

// Google never answers the delete: the account survives.
const DELETE_FAILS = { [AUTH.delete]: { abort: true } };

/** Open one page of the brand over what the browser has stored, its client booted for this visitor. */
async function openPage({ href, policy = 'authenticated', html = '', stored = {}, uid = ORPHAN_UID, account, routes = {} }) {
  const { pathname } = new URL(href);
  const page = await brandPage({
    url: href,
    html: `<html data-page-path="${pathname}"><body>${html}</body></html>`,
    routes: { ...googleAuth({ uid }), [SIGNUP]: { json: {} }, ...routes },
    modules: MODULES,
  });
  await page.call(async ({ omega, visit }, config, blob, visitor) => {
    omega.storage.set('', blob);
    await visit.boot(config, visitor);
  }, {
    ...PAGE_CONFIG,
    environment: 'production',
    brand: { id: 'brand', url: 'https://brand.test' },
    cloud: CLOUD,
    auth: { config: { policy, redirects: { authenticated: '/dashboard/account', unauthenticated: '/signin' } } },
  }, stored, { account });

  return {
    ...page,
    /** What the browser holds and shows now; `signedIn` is the SDK's own current user. */
    look: () => page.call(({ omega, visit }, orphan) => ({
      ...visit.watched,
      notifications: visit.notifications(),
      marker: omega.storage.get(`temporary.orphanedAccount.${orphan}`, null),
      signedIn: omega.firebaseAuth.currentUser?.uid ?? null,
    }), ORPHAN_UID),
  };
}

/** Return to the account page with a saved session, and let the real policy listener (the retry's call site) hear `states` states. */
async function comeBack(t, { states, routes, ...options }) {
  const page = await openPage({ href: 'https://brand.test/dashboard/account', routes: { 'GET /signin': { abort: true }, ...routes }, ...options });
  await page.call(async ({ policy, omega, visit }, count) => {
    policy.default({ omega });
    await visit.heard(count);
    await visit.answered();
  }, states);
  const seen = await page.look();
  await arrived(t, page.requests, seen.sentTo);

  return { ...seen, deletes: page.requests(AUTH.delete) };
}

/** Sign in on /signin with an account Google has just made, and reverse it. */
async function reverse(routes = {}) {
  const page = await openPage({
    href: 'https://brand.test/signin', policy: 'unauthenticated', account: CONSENTLESS_ACCOUNT, html: '<form id="auth-form"></form>', routes,
  });
  await page.call(async ({ oauth, forms, omega }) => {
    const formManager = new forms.FormManager(omega, '#auth-form', { autoReady: false });
    await oauth.reverseAccidentalSignup({ formManager }, omega.firebaseAuth.currentUser);
  });

  return { ...await page.look(), deletes: page.requests(AUTH.delete) };
}

// Where the visitor lands once nobody is signed in on the account page.
const KICKED_OUT = ['https://brand.test/signin?returnUrl=https%3A%2F%2Fbrand.test%2Fdashboard%2Faccount'];

describe('auth-orphan', () => {
  test('orphan: a marked account is deleted on return, and the marker is dropped', async (t) => {
    // Two states: the saved session, and the sign-out the delete causes.
    const seen = await comeBack(t, { states: 2, stored: MARKED, account: CONSENTLESS_ACCOUNT });

    assert.strictEqual(seen.deletes.length, 1, 'the reversal that failed is re-attempted');
    assert.strictEqual(seen.marker, null, 'a cleaned-up orphan is not marked any more');
    assert.strictEqual(seen.signedIn, null);
    assert.deepStrictEqual(seen.asked, [], 'an orphan must not post signup metadata');
    assert.deepStrictEqual(seen.sentTo, KICKED_OUT, 'the delete signs the user out: that state change alone owns the page from here');
    assert.deepStrictEqual(seen.notifications.map(({ message }) => message), ['This account hasn\'t completed setup. Please sign up first.'], 'the user is told why they are not signed in');
  });

  test('orphan: a second delete failure signs the user out and reports it, marker held', async (t) => {
    const seen = await comeBack(t, { states: 2, stored: MARKED, account: CONSENTLESS_ACCOUNT, routes: DELETE_FAILS });

    assert.strictEqual(seen.deletes.length, 1, 'precondition: the delete was tried');
    assert.strictEqual(seen.signedIn, null, 'the old backstop\'s effect: the orphan does not stay signed in');
    assert.deepStrictEqual(seen.reports.map(({ message }) => message), ['Failed to delete an orphaned account on return'], 'a delete that failed twice is worth a report');
    assert.deepStrictEqual(seen.notifications.map(({ danger }) => danger), [true]);
    assert.strictEqual(seen.marker, MARKED_AT, 'the marker holds: the next visit tries again');
    assert.deepStrictEqual(seen.asked, [], 'an orphan must not post signup metadata');
    assert.deepStrictEqual(seen.sentTo, KICKED_OUT);
  });

  test('orphan: an unmarked mid-signup user is never touched', async (t) => {
    // The seconds after a legitimate signup: consent-less doc, post still to come.
    const seen = await comeBack(t, { states: 1, uid: 'fresh-uid', account: CONSENTLESS_ACCOUNT });

    assert.deepStrictEqual(seen.deletes, [], 'no marker, no delete: this is the normal post-signup state');
    assert.strictEqual(seen.signedIn, 'fresh-uid');
    assert.deepStrictEqual(seen.signOuts, []);
    assert.deepStrictEqual(seen.notifications, []);
    assert.deepStrictEqual(seen.asked, ['/omega/user/signup'], 'the signup metadata post still goes out');
  });

  test('orphan: a marked account that HAS legal consent is left alone and unmarked', async (t) => {
    // Signed up for real since (on another device, say): consent on record wins
    // over any marker this browser is holding.
    const seen = await comeBack(t, {
      states: 1, stored: MARKED, account: { flags: { signupProcessed: true }, consent: { legal: { status: 'granted' } } },
    });

    assert.deepStrictEqual(seen.deletes, [], 'a consented account is somebody\'s real account');
    assert.strictEqual(seen.signedIn, ORPHAN_UID);
    assert.strictEqual(seen.marker, null, 'the stale marker is dropped');
  });

  test('orphan: a reversal whose delete fails marks the uid for the next visit', async (t) => {
    const seen = await reverse(DELETE_FAILS);

    assert.strictEqual(seen.deletes.length, 1, 'precondition: the delete was tried');
    assert.ok(seen.marker, 'the browser that failed the delete is the only thing that knows');
    assert.deepStrictEqual(seen.reports.map(({ message }) => message), ['Failed to reverse accidental signup'], 'the failure is still reported');
  });

  test('orphan: a reversal that deletes cleanly marks nothing', async (t) => {
    const seen = await reverse();

    assert.strictEqual(seen.deletes.length, 1, 'precondition: the account was deleted');
    assert.strictEqual(seen.marker, null, 'nothing survived to clean up');
  });

  test('orphan: a deliberate signup clears the markers before the account is touched', async (t) => {
    const page = await openPage({
      href: 'https://brand.test/signup',
      policy: 'unauthenticated',
      stored: MARKED,
      html: `<form id="auth-form">
        <input type="checkbox" id="consent-legal" name="consentLegal"><label for="consent-legal">I agree to the Terms</label>
        <button type="submit" data-provider="google.com">Google</button>
      </form>`,
    });
    await page.call(({ pages }) => { pages.default(); });
    await page.page.waitForSelector('#auth-form[data-form-state="ready"]');

    // The signup submit: consent ticked, Google pressed.
    await page.page.click('#consent-legal');
    await page.page.click('[data-provider="google.com"]');
    await t.waitFor(() => assert.strictEqual(page.requests(AUTH.handler).length, 1, 'the visitor leaves for Google'), { timeout: SPAWN_TIMEOUT });

    assert.strictEqual((await page.look()).marker, null, 'a user consenting to an account must never be deleted by the backstop');
    assert.deepStrictEqual(await page.call(({ omega }) => omega.storage.get('consent.legal')), { granted: true, text: 'I agree to the Terms' }, 'and the consent stash still happens');
    assert.deepStrictEqual(await page.call(({ omega }) => omega.storage.get('consent.marketing')), { granted: false, text: '' }, 'a missing label is stashed as an empty string, which the signup route takes');
  });
});
