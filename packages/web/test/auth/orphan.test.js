/**
 * The failed-delete orphan backstop (`core/js/libs/auth/orphan.js`):
 * `libs/auth/oauth.js` MARKS the uid when the reversal's delete fails,
 * `core/auth.js` RETRIES it on a later visit, and `libs/auth/forms.js` CLEARS the
 * marker the moment a signup captures consent.
 *
 * The marker is the whole false-positive gate: every account is consent-less for
 * the seconds before its page's own request lands, so only the browser that failed
 * the delete can tell an orphan. The delete is the backend's, its answer on the
 * route. The backend has the last word about the terms too, and says nothing of
 * them unless a case has it answer; what a page does with a no is agree.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test, happensWithin, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { LISTEN, NETWORK_CHECK } = require('../../dist/vendor/devkit/test/firebase-emulator.js');
const { arrived } = require('../lib/arrived.js');
const { brandPage } = require('../lib/brand-page.js');
const { googleAuth, session, claimsOf, AUTH, CLOUD } = require('../lib/google-auth.js');
const { CORE_DIR } = require('../lib/web-target.js');

const MODULES = {
  policy: path.join(CORE_DIR, 'js', 'core', 'auth.js'),
  oauth: path.join(CORE_DIR, 'js', 'libs', 'auth', 'oauth.js'),
  orphan: path.join(CORE_DIR, 'js', 'libs', 'auth', 'orphan.js'),
  pages: path.join(CORE_DIR, 'js', 'libs', 'auth', 'index.js'),
  forms: require.resolve('@omega.js/client/modules/form-manager.js'),
  visit: path.join(__dirname, '..', 'lib', 'page', 'auth.js'),
};

const ACTIVITY = 'POST /omega/user/activity';
const DELETE = 'DELETE /omega/user';

// A live orphan as the listener sees it: signed in, and consent-less because the
// account was never signed up for.
const ORPHAN_UID = 'orphan-uid';
const CONSENTLESS_ACCOUNT = { flags: { signupProcessed: false }, consent: {} };
const AGREED_ACCOUNT = { flags: { signupProcessed: true }, consent: { legal: { status: 'granted' } } };
const MARKED_AT = 1756600000000;
const MARKED = { temporary: { orphanedAccount: { [ORPHAN_UID]: MARKED_AT } } };

const ACCOUNT_PAGE = 'https://brand.test/dashboard/account';

// The backend's no: this person never agreed.
const NEVER_AGREED = { [ACTIVITY]: { json: { agreed: false } } };

const DELETED = { json: { success: true } };

// The delete never reaches the backend: the account survives.
const LOST = { abort: true };
const DELETE_FAILS = { [DELETE]: LOST };

/** Whose account each delete was asked for, by the token it carried. */
const askedFor = (deletes) => deletes.map(({ headers }) => claimsOf(headers.authorization).sub);

// Nothing gets through to Firestore, so the client's own read of the account fails.
const NO_CONNECTION = { ...NETWORK_CHECK, [LISTEN]: { abort: true } };

// The pages a visitor could be sent to.
const ELSEWHERE = Object.fromEntries(['/signin', '/agree'].map((to) => [`GET ${to}`, { abort: true }]));

/** Open one page of the brand over what the browser has stored, its client booted for this visitor. */
async function openPage({ href, policy = 'authenticated', authConfig = {}, html = '', stored = {}, uid = ORPHAN_UID, account, offline = false, routes = {} }) {
  const { pathname } = new URL(href);
  const page = await brandPage({
    url: href,
    html: `<html data-page-path="${pathname}"><body>${html}</body></html>`,
    routes: { ...googleAuth({ uid }), [ACTIVITY]: () => new Promise(() => {}), [DELETE]: DELETED, ...routes },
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
    auth: { config: { policy, redirects: { authenticated: '/dashboard/account', unauthenticated: '/signin' }, ...authConfig } },
  }, stored, { account, offline });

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

/**
 * Return to the account page with a saved session, and let the real policy listener (the retry's call site) finish
 * with the account that landed, or where the person `leaves`, with their sign-out.
 */
async function comeBack(t, { leaves = false, routes, ...options }) {
  const page = await openPage({ href: ACCOUNT_PAGE, routes: { ...ELSEWHERE, ...routes }, ...options });
  await page.call(async ({ policy, omega, visit }, isLeaving) => {
    policy.default({ omega });
    await (isLeaving ? visit.left() : visit.heard(1));
  }, leaves);
  const seen = await page.look();
  await arrived(t, page.requests, seen.sentTo);

  return { ...seen, deletes: page.requests(DELETE), sent: page.requests(ACTIVITY) };
}

/** Each agreement the page sent. */
const agreements = ({ sent }) => sent.map(({ body }) => body.consent).filter(Boolean);

/** /signin with an account signed in that Google has just made, its reversal under way: `reversed()` waits for its end. */
async function reversing(routes) {
  const page = await openPage({
    href: 'https://brand.test/signin', policy: 'unauthenticated', account: CONSENTLESS_ACCOUNT, html: '<form id="auth-form"></form>', routes,
  });
  await page.call(({ oauth, forms, omega }) => {
    const formManager = new forms.FormManager(omega, '#auth-form', { autoReady: false });
    window.reversed = oauth.reverseAccidentalSignup({ formManager }, omega.firebaseAuth.currentUser);
  });

  return { ...page, reversed: () => page.call(async () => { await window.reversed; }) };
}

/** Sign in on /signin with an account Google has just made, and reverse it. */
async function reverse(routes = {}) {
  const page = await reversing(routes);
  await page.reversed();

  return { ...await page.look(), deletes: page.requests(DELETE), google: page.requests(AUTH.delete) };
}

/** The sign-in page at this address, its guard and its form started, for the marked account the backend says no of. */
async function signInPage(href, { routes, ...options }) {
  const page = await openPage({
    href,
    policy: 'unauthenticated',
    stored: MARKED,
    account: CONSENTLESS_ACCOUNT,
    html: '<form id="auth-form"><input type="email" name="email"><button type="submit" data-provider="email">Sign in</button></form>',
    routes: { ...NEVER_AGREED, 'GET /agree': { abort: true }, 'GET /dashboard/account': { abort: true }, ...routes },
    ...options,
  });
  await page.call(({ policy, omega, pages }) => {
    policy.default({ omega });
    pages.default();
  });
  return page;
}

// Where the visitor lands once nobody is signed in on the account page.
const KICKED_OUT = ['https://brand.test/signin?returnUrl=https%3A%2F%2Fbrand.test%2Fdashboard%2Faccount'];

describe('auth-orphan', () => {
  test('orphan: a marked account is deleted on return, and the marker is dropped', async (t) => {
    const seen = await comeBack(t, { leaves: true, stored: MARKED, account: CONSENTLESS_ACCOUNT, routes: NEVER_AGREED });

    assert.deepStrictEqual(askedFor(seen.deletes), [ORPHAN_UID], 'the reversal that failed is re-attempted');
    assert.strictEqual(seen.marker, null, 'a cleaned-up orphan is not marked any more');
    assert.strictEqual(seen.signedIn, null);
    assert.deepStrictEqual(agreements(seen), [], 'nobody agreed for an orphan');
    assert.deepStrictEqual(seen.sentTo, KICKED_OUT, 'the delete signs the user out: that state change alone owns the page from here');
    assert.deepStrictEqual(seen.notifications.map(({ message }) => message), ['This account hasn\'t completed setup. Please sign up first.'], 'the user is told why they are not signed in');
  });

  test('orphan: a second delete failure signs the user out and reports it, marker held', async (t) => {
    const seen = await comeBack(t, { leaves: true, stored: MARKED, account: CONSENTLESS_ACCOUNT, routes: { ...NEVER_AGREED, ...DELETE_FAILS } });

    // A lost request may be sent once more, always for the same account
    assert.deepStrictEqual([...new Set(askedFor(seen.deletes))], [ORPHAN_UID], 'precondition: the delete was tried');
    assert.strictEqual(seen.signedIn, null, 'the orphan does not stay signed in');
    assert.deepStrictEqual(seen.reports.map(({ message }) => message), ['Failed to delete an orphaned account on return'], 'a delete that failed twice is worth a report');
    assert.deepStrictEqual(seen.notifications.map(({ danger }) => danger), [true]);
    assert.strictEqual(seen.marker, MARKED_AT, 'the marker holds: the next visit tries again');
    assert.deepStrictEqual(agreements(seen), [], 'nobody agreed for an orphan');
    assert.deepStrictEqual(seen.sentTo, KICKED_OUT);
  });

  test('orphan: an unmarked mid-signup user is never touched', async (t) => {
    // The seconds after a legitimate signup: consent-less doc, its request on the way.
    const seen = await comeBack(t, { uid: 'fresh-uid', account: CONSENTLESS_ACCOUNT });

    assert.deepStrictEqual(seen.deletes, [], 'no marker, no delete: this is the normal post-signup state');
    assert.strictEqual(seen.signedIn, 'fresh-uid');
    assert.deepStrictEqual(seen.signOuts, []);
    assert.deepStrictEqual(seen.notifications, []);
    assert.strictEqual(seen.sent.length, 1, 'the request that finishes the account goes out');
  });

  test('orphan: a change of the account in the middle of a visit asks no second time', async () => {
    const { call, look, requests } = await openPage({ href: ACCOUNT_PAGE, account: CONSENTLESS_ACCOUNT });
    await call(async ({ policy, omega, visit }, uid, markedAt, changed) => {
      policy.default({ omega });
      await visit.heard(1);
      // Marked only now, so a second look would find it
      omega.storage.set(`temporary.orphanedAccount.${uid}`, markedAt);
      await visit.change(changed);
      await visit.heard(2);
    }, ORPHAN_UID, MARKED_AT, { ...CONSENTLESS_ACCOUNT, subscription: { product: { id: 'premium' }, status: 'active' } });
    const seen = await look();

    assert.deepStrictEqual(requests(DELETE), []);
    assert.strictEqual(seen.signedIn, ORPHAN_UID);
    assert.strictEqual(seen.marker, MARKED_AT, 'and the next visit still finds it');
  });

  test('orphan: a marked account that HAS legal consent is left alone and unmarked', async (t) => {
    // Signed up for real since (on another device, say): consent on record wins
    // over any marker this browser is holding.
    const seen = await comeBack(t, { stored: MARKED, account: AGREED_ACCOUNT });

    assert.deepStrictEqual(seen.deletes, [], 'a consented account is somebody\'s real account');
    assert.strictEqual(seen.signedIn, ORPHAN_UID);
    assert.strictEqual(seen.marker, null, 'the stale marker is dropped');
  });

  // Whether the page deleted a marked account in a short while, or signed it out.
  const isTouched = (t, page) => happensWithin(t, async () => {
    const { signOuts, signedIn } = await page.look();
    assert.ok(page.requests(DELETE).length + signOuts.length > 0 || signedIn === null);
  }, { timeout: 750, interval: 1 });

  // An account that cannot be read looks like one nobody signed up for, and this one is somebody's.
  test('orphan: a marked account that cannot be read is left alone, and unmarked once a read says it agreed', async (t) => {
    const page = await openPage({ href: ACCOUNT_PAGE, stored: MARKED, account: {}, offline: true, routes: { ...ELSEWHERE, ...NEVER_AGREED, ...NO_CONNECTION } });
    const isStale = await page.call(({ policy, omega }) => {
      policy.default({ omega });
      return omega.auth.state.stale;
    });
    assert.strictEqual(isStale, true, 'the premise: the page has no account to go by');
    assert.strictEqual(await isTouched(t, page), false);
    assert.strictEqual((await page.look()).marker, MARKED_AT, 'the marker waits for a read');

    await page.call(({ visit }, account) => visit.reconnect(account), AGREED_ACCOUNT);

    await t.waitFor(async () => assert.strictEqual((await page.look()).marker, null), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(await isTouched(t, page), false);
  });

  for (const [named, answer] of [
    ['cannot say', { status: 500, body: 'Internal error' }],
    ['says that they did, the record a step behind', { json: { agreed: true } }],
  ]) {
    test(`orphan: a marked account is left alone where the backend, asked whether they agreed, ${named}`, async (t) => {
      const page = await openPage({ href: ACCOUNT_PAGE, stored: MARKED, account: CONSENTLESS_ACCOUNT, routes: { ...ELSEWHERE, [ACTIVITY]: answer } });
      await page.call(({ policy, omega }) => { policy.default({ omega }); });
      await t.waitFor(() => assert.strictEqual(page.requests(ACTIVITY).length, 1, 'it is asked'), { timeout: SPAWN_TIMEOUT });

      assert.strictEqual(await isTouched(t, page), false);
    });
  }

  // The link's end and the deletion both want the page, and neither may leave it with a form nobody can use.
  test('orphan: a dead sign-in link opened by somebody whose account is deleted meanwhile leaves them a form that takes input', async (t) => {
    const page = await signInPage('https://brand.test/signin?authCustomToken=expired', {
      routes: {
        [AUTH.customToken]: ({ body }) => (body.token === 'expired'
          ? { status: 400, json: { error: { code: 400, message: 'INVALID_CUSTOM_TOKEN' } } }
          : session({ uid: ORPHAN_UID, email: 'a@brand.test' })),
      },
    });

    await t.waitFor(async () => {
      const { signedIn, sentTo, marker } = await page.look();
      assert.deepStrictEqual({ signedIn, sentTo, marker }, { signedIn: null, sentTo: [], marker: null });
    }, { timeout: SPAWN_TIMEOUT });
    await page.page.waitForSelector('#auth-form[data-form-state="ready"]', { timeout: SPAWN_TIMEOUT });
  });

  // The form is open while the backend still answers, and whoever comes through it is not the account that goes.
  for (const [named, answer] of [['is deleted', DELETED], ['cannot be deleted', LOST]]) {
    test(`orphan: somebody who signs in through the form meanwhile stays signed in once the marked account before them ${named}`, async (t) => {
      const backend = Promise.withResolvers();
      const page = await signInPage('https://brand.test/signin', {
        html: `<form id="auth-form"><input type="email" name="email"><input type="password" name="password">
          <button type="submit" data-provider="email">Sign in</button></form>`,
        routes: { [DELETE]: () => backend.promise },
      });
      await t.waitFor(() => assert.strictEqual(page.requests(DELETE).length, 1, 'the delete is on its way'), { timeout: SPAWN_TIMEOUT });
      // The clean-up that runs, so the case waits for its end
      await page.call(({ orphan }, uid) => { window.cleaned = orphan.retryOrphanCleanup({ user: { uid }, stale: true }); }, ORPHAN_UID);

      await page.page.waitForSelector('#auth-form[data-form-state="ready"]', { timeout: SPAWN_TIMEOUT });
      await page.page.type('[name="email"]', 'b@brand.test');
      await page.page.type('[name="password"]', 'a-test-password');
      await page.page.click('[data-provider="email"]');
      await t.waitFor(async () => assert.strictEqual((await page.look()).signedIn, 'b@brand.test', 'the form signs them in'), { timeout: SPAWN_TIMEOUT });

      backend.resolve(answer);
      const seen = await page.call(async ({ omega, visit }) => {
        const isHandled = await window.cleaned;
        return {
          isHandled,
          signedIn: omega.firebaseAuth.currentUser?.uid ?? null,
          shows: (await omega.auth.getUser()).uid,
          // The form greets them, and nothing else speaks to them
          told: visit.notifications().map(({ message }) => message).filter((message) => message !== 'Successfully signed in!'),
        };
      });

      assert.deepStrictEqual(seen, { isHandled: true, signedIn: 'b@brand.test', shows: 'b@brand.test', told: [] });
    });
  }

  // A brand that signs its visitors in on its own host alone: this one is deleted here, and signs in there.
  test('orphan: on another host of the brand\'s, somebody whose account is deleted is moved to the sign-in page of the brand\'s own host, once', async (t) => {
    const page = await signInPage('https://www.brand.test/signin', {
      authConfig: { allowSubdomainAuth: false }, routes: { 'GET https://brand.test/signin': { abort: true } },
    });

    await t.waitFor(async () => {
      const { signedIn, sentTo, marker } = await page.look();
      assert.deepStrictEqual({ signedIn, sentTo, marker }, { signedIn: null, sentTo: ['https://brand.test/signin'], marker: null });
    }, { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(page.requests(DELETE).length, 1);
  });

  test('orphan: a reversal whose delete fails marks the uid for the next visit', async (t) => {
    const seen = await reverse(DELETE_FAILS);

    assert.deepStrictEqual([...new Set(askedFor(seen.deletes))], [ORPHAN_UID], 'precondition: the delete was tried');
    assert.ok(seen.marker, 'the browser that failed the delete is the only thing that knows');
    assert.strictEqual(seen.signedIn, null, 'nobody goes on in an account that is to go');
    assert.deepStrictEqual(seen.reports.map(({ message }) => message), ['Failed to reverse accidental signup'], 'the failure is still reported');
  });

  test('orphan: a reversal has the backend delete that account, asks nothing of Google, ends its session and marks nothing', async () => {
    const seen = await reverse();

    assert.deepStrictEqual(askedFor(seen.deletes), [ORPHAN_UID]);
    assert.deepStrictEqual(seen.google, []);
    assert.strictEqual(seen.signedIn, null);
    assert.strictEqual(seen.marker, null, 'nothing survived to clean up');
  });

  // The form is shut while the backend answers, and another tab of the same browser is not
  for (const [named, answer, isMarked] of [['is deleted', DELETED, false], ['cannot be deleted', LOST, true]]) {
    test(`orphan: somebody another tab signs in while an accidental account goes stays signed in once it ${named}`, async (t) => {
      const backend = Promise.withResolvers();
      const page = await reversing({ [DELETE]: () => backend.promise });
      await t.waitFor(() => assert.strictEqual(page.requests(DELETE).length, 1, 'the delete is on its way'), { timeout: SPAWN_TIMEOUT });
      await page.call(({ visit }) => visit.signIn('b@brand.test'));

      backend.resolve(answer);
      await page.reversed();

      const { signedIn, marker } = await page.look();
      assert.deepStrictEqual({ signedIn, isMarked: marker !== null }, { signedIn: 'b@brand.test', isMarked });
    });
  }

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
    const { legal, marketing } = await page.call(({ omega }) => omega.storage.session.get('consent'));
    assert.deepStrictEqual(legal, { granted: true, text: 'I agree to the Terms' }, 'and the tab keeps the ticks');
    assert.deepStrictEqual(marketing, { granted: false, text: '' }, 'a missing label is kept as an empty string, which the route takes');
  });
});
