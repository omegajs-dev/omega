/**
 * The page auth policy (`core/js/core/auth.js`): on every auth state change, does
 * the current page keep the user or navigate them away?
 *
 * The visitor signs in and out through the real client and the real Firebase
 * SDK, with Google's answers on the routes. Navigation is the assertion: each
 * place the page would be sent is aborted, so it stays to be read.
 */
const assert = require('node:assert/strict');
const { describe, test, happensWithin, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { User, savedAccount } = require('../../dist/vendor/account/index.js');
const { LISTEN, NETWORK_CHECK } = require('../../dist/vendor/devkit/test/firebase-emulator.js');
const { arrived } = require('../lib/arrived.js');
const { authSite } = require('../lib/auth-site.js');
const { brandPage } = require('../lib/brand-page.js');
const { googleAuth, returnFromProvider, session, AUTH, CLOUD, REDIRECT_PENDING } = require('../lib/google-auth.js');
const { keptSession } = require('../lib/kept-session.js');
const { CORE_DIR } = require('../lib/web-target.js');

const MODULES = {
  policy: path.join(CORE_DIR, 'js', 'core', 'auth.js'),
  // The ?authSignout handler runs beside the policy listener on a real page boot,
  // and a signout that blocks the next sign-in only shows when both drive the same
  // window.
  sessionParams: path.join(CORE_DIR, 'js', 'libs', 'auth', 'session-params.js'),
  // The auth PAGES orchestrator, the other half of a /signin or /signup boot: it
  // disables the form, runs the OAuth return leg, and re-enables.
  pages: path.join(CORE_DIR, 'js', 'libs', 'auth', 'index.js'),
  visit: path.join(__dirname, '..', 'lib', 'page', 'auth.js'),
  pixels: path.join(__dirname, '..', 'lib', 'page', 'pixels.js'),
};

const ACTIVITY = 'POST /omega/user/activity';
const TOKEN = 'POST /omega/user/token';

// Where the policies below send a visitor.
const DESTINATIONS = ['/signin', '/pricing', '/dashboard/account', '/dashboard/stream'];

// A signed-up account: its page has nothing to send, so a test reads as policy only.
const SETTLED_ACCOUNT = {
  flags: { signupProcessed: true },
  consent: { legal: { status: 'granted' } },
};

// The seconds after a signup: the account doc exists (or resolves empty) but the
// route has not written flags.signupProcessed yet. The NORMAL state, not a
// failure: it is what makes the page send its one request.
const PENDING_ACCOUNT = { flags: { signupProcessed: false } };

const REDIRECTS = { authenticated: '/dashboard/account', unauthenticated: '/signin' };

const SIGNIN_WITH_RETURN = 'https://brand.test/signin?returnUrl=https%3A%2F%2Fbrand.test%2Fdashboard%2Faccount';

/**
 * Open one page of the brand, its client ready to boot over `policy`; `pagePath` is what the build
 * stamps on it, and `authConfig` is what else the brand set beside the policy.
 */
async function openPage(t, { href, policy, roles = null, pagePath = '/dashboard/account', html = '', routes = {}, brandUrl = 'https://brand.test', authConfig = {} }) {
  const own = new URL(href).pathname;
  const page = await brandPage({
    modules: MODULES,
    url: href,
    html: `<html data-page-path="${pagePath}"><body>${html}</body></html>`,
    routes: {
      ...googleAuth(),
      ...Object.fromEntries(DESTINATIONS.filter((to) => to !== own).map((to) => [`GET ${to}`, { abort: true }])),
      ...routes,
    },
  });

  const config = {
    ...PAGE_CONFIG,
    environment: 'production',
    brand: { id: 'brand', url: brandUrl },
    cloud: CLOUD,
    auth: { config: { policy, roles, redirects: REDIRECTS, ...authConfig } },
  };

  return {
    ...page,
    config,
    /** What the page did so far, once the browser has really gone to each place it was sent. */
    async watched() {
      const seen = await page.call(({ visit }) => ({ ...visit.watched, notifications: visit.notifications() }));
      await arrived(t, page.requests, seen.sentTo);
      return seen;
    },
  };
}

/**
 * Boot the real policy over one visitor and let it finish with the state the
 * client restored. `setUp` is a page function run between the two.
 */
async function boot(t, { account, denied, setUp = () => {}, ...options }) {
  const page = await openPage(t, options);

  await page.call(async ({ visit }, config, visitor) => { await visit.boot(config, visitor); }, page.config, { account, denied });
  await page.call(setUp);
  await page.call(async ({ policy, omega, visit }, listens) => {
    policy.default({ omega });
    if (listens) await visit.heard(1);
  }, options.policy !== 'disabled');

  return {
    ...page,
    /** Sign the visitor out, and wait until the listener has heard `count` states in all. */
    signOut: (count) => page.call(async ({ omega, visit }, states) => {
      await omega.auth.signOut();
      await visit.heard(states);
    }, count),
  };
}

const ON_SIGNIN = { href: 'https://brand.test/signin', policy: 'unauthenticated', pagePath: '/signin' };
const ON_ACCOUNT = { href: 'https://brand.test/dashboard/account', policy: 'authenticated' };

describe('auth-policy', () => {
  test('auth policy: signed out on an authenticated page kicks the user to signin with a return url', async (t) => {
    const { watched } = await boot(t, ON_ACCOUNT);

    assert.deepStrictEqual((await watched()).sentTo, [SIGNIN_WITH_RETURN]);
  });

  test('auth policy: signed in on an unauthenticated page bounces to the authenticated destination', async (t) => {
    const { watched } = await boot(t, { ...ON_SIGNIN, account: SETTLED_ACCOUNT });

    assert.deepStrictEqual((await watched()).sentTo, ['https://brand.test/dashboard/account']);
  });

  test('auth policy: signed in on an unauthenticated page prefers returnUrl over the default', async (t) => {
    const { watched } = await boot(t, {
      ...ON_SIGNIN,
      href: 'https://brand.test/signin?returnUrl=https%3A%2F%2Fbrand.test%2Fpricing',
      account: SETTLED_ACCOUNT,
    });

    assert.deepStrictEqual((await watched()).sentTo, ['https://brand.test/pricing']);
  });

  test('auth policy: a signout in flight with a returnUrl keeps the user on the page', async (t) => {
    // The first state: still signed in, param present, sets justSignedOut.
    const { watched, signOut } = await boot(t, {
      ...ON_ACCOUNT,
      href: 'https://brand.test/dashboard/account?authSignout=true&returnUrl=https%3A%2F%2Fbrand.test%2Fdashboard%2Faccount',
      account: SETTLED_ACCOUNT,
    });
    // The state change the signout produces: no kick-out, the page re-authenticates.
    await signOut(2);

    assert.deepStrictEqual((await watched()).sentTo, []);
  });

  test('auth policy: the suppression is one-shot: the next signed-out state still kicks out', async (t) => {
    const { call, watched, signOut } = await boot(t, {
      ...ON_ACCOUNT,
      href: 'https://brand.test/dashboard/account?authSignout=true&returnUrl=https%3A%2F%2Fbrand.test%2Fdashboard%2Faccount',
      account: SETTLED_ACCOUNT,
    });
    await signOut(2);

    // A later signed-out state of the same page: the client re-reads the account.
    await call(async ({ omega, visit }) => {
      await omega.auth.reload();
      await visit.heard(3);
    });

    assert.deepStrictEqual((await watched()).sentTo, [
      'https://brand.test/signin?returnUrl=https%3A%2F%2Fbrand.test%2Fdashboard%2Faccount%3FauthSignout%3Dtrue%26returnUrl%3Dhttps%253A%252F%252Fbrand.test%252Fdashboard%252Faccount',
    ]);
  });

  test('auth policy: a stale signed-in state after the authSignout param is stripped keeps the page', async (t) => {
    // What handleAuthSignout leaves behind mid-signout: the flag set, and the URL
    // already stripped of ?authSignout, so only the flag can catch the stale event.
    const { call, watched, signOut } = await boot(t, {
      ...ON_SIGNIN,
      account: SETTLED_ACCOUNT,
      setUp: () => { window.__OMEGA_SIGNOUT_IN_PROGRESS = true; },
    });
    const flag = () => call(() => window.__OMEGA_SIGNOUT_IN_PROGRESS);

    assert.deepStrictEqual((await watched()).sentTo, [], 'the stale signed-in event must not bounce off /signin');
    assert.strictEqual(await flag(), true, 'the flag holds until the signed-out event lands');

    // The signed-out event the flag was waiting for: clears it, page stays put.
    await signOut(2);

    assert.strictEqual(await flag(), false);
    assert.deepStrictEqual((await watched()).sentTo, []);
  });

  test('auth policy: the signed-out state clears the signout flag and falls through to the normal path', async (t) => {
    const { call, watched } = await boot(t, {
      ...ON_ACCOUNT,
      setUp: () => { window.__OMEGA_SIGNOUT_IN_PROGRESS = true; },
    });

    assert.strictEqual(await call(() => window.__OMEGA_SIGNOUT_IN_PROGRESS), false);
    assert.deepStrictEqual((await watched()).sentTo, [SIGNIN_WITH_RETURN], 'no returnUrl to stay for: the authenticated page still kicks the user out');
  });

  test('auth policy: a signed-OUT visit to ?authSignout=true never wedges the next sign-in', async (t) => {
    // Nobody is signed in: checkout's switch-account link and the legacy reset
    // redirects both land here. signOut() changes no uid, so firebase fires NO
    // state change, so nothing would ever clear a flag set now.
    const { call, watched } = await boot(t, { ...ON_SIGNIN, href: 'https://brand.test/signin?authSignout=true' });

    const after = await call(async ({ sessionParams }) => {
      await sessionParams.handleAuthSignout();
      return { flagged: '__OMEGA_SIGNOUT_IN_PROGRESS' in window, url: location.href };
    });

    assert.strictEqual(after.flagged, false, 'no state change is coming: the flag must not be set');
    assert.strictEqual((await watched()).signOuts.length, 1, 'the signOut still runs unconditionally');
    assert.strictEqual(after.url, 'https://brand.test/signin', 'and the param is still stripped');

    // The user signs in on this same page load: the policy must still bounce them.
    await call(async ({ visit }) => {
      await visit.signIn();
      await visit.heard(2);
    });

    assert.deepStrictEqual((await watched()).sentTo, ['https://brand.test/dashboard/account'], 'a swallowed sign-in strands the user on /signin');
  });

  test('auth policy: a signed-IN visit to ?authSignout=true still flags the signout for the listener', async (t) => {
    const { call, watched } = await boot(t, {
      ...ON_ACCOUNT,
      href: 'https://brand.test/dashboard/account?authSignout=true',
      account: SETTLED_ACCOUNT,
    });

    await call(async ({ sessionParams, visit }) => {
      await sessionParams.handleAuthSignout();
      await visit.heard(2);
    });

    assert.deepStrictEqual((await watched()).signOuts, [{ flagged: true }], 'a real signout is in flight: the flag guards the stale event');
    assert.strictEqual(await call(() => window.__OMEGA_SIGNOUT_IN_PROGRESS), false, 'and the signed-out state change it was waiting for clears it');
  });

  // The page itself is in token.test.js, out of Chrome's real cache; a brand's own can stand at `/token/`.
  test('auth policy: a brand\'s own page at `/token/` loads again when Back brings it out of the browser\'s cache', async (t) => {
    const { page } = await boot(t, { ...ON_ACCOUNT, href: 'https://brand.test/token/', pagePath: '/token/', account: SETTLED_ACCOUNT });

    await page.evaluate(() => {
      window.__asLeft = true;
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });

    await page.waitForFunction(() => !window.__asLeft, { timeout: SPAWN_TIMEOUT });
  });

  // An ?authCustomToken expires in an hour, so a DURABLE url (an OBS dock, a
  // kiosk, a bookmark) carries an `api.privateKey` instead, and trades it for a
  // fresh custom token at POST /omega/user/token on every load.
  test('auth policy: ?authPrivateKey trades the key for a custom token and follows the return url', async (t) => {
    const { call, config, watched, requests } = await openPage(t, {
      ...ON_SIGNIN,
      href: 'https://brand.test/signin?authPrivateKey=pk-live-abc123&returnUrl=%2Fdashboard%2Fstream',
      routes: { [TOKEN]: { json: { token: 'minted-custom-token' } } },
    });

    const handled = await call(async ({ visit, sessionParams }, settings) => {
      await visit.boot(settings);
      return sessionParams.handlePrivateKeySignin();
    }, config);

    assert.strictEqual(handled, true, 'the handler owns the page from here');
    const asked = requests(TOKEN);
    assert.strictEqual(asked.length, 1);
    assert.strictEqual(asked[0].headers.authorization, 'Bearer pk-live-abc123', 'the key IS the credential: sent as the Bearer, never as the signed-in ID token');
    assert.deepStrictEqual(requests(AUTH.customToken).map(({ body }) => body.token), ['minted-custom-token'], 'the MINTED token signs the user in');
    assert.strictEqual(await call(() => location.href), 'https://brand.test/signin?returnUrl=%2Fdashboard%2Fstream', 'the key is stripped from the address bar before the page moves');

    const { sentTo, printed } = await watched();
    assert.deepStrictEqual(sentTo, ['https://brand.test/dashboard/stream']);
    assert.ok(printed.some((line) => line.includes('private key')), 'precondition: the console was read');
    assert.ok(!printed.join(' ').includes('pk-live-abc123'), 'a credential must never be printed');
  });

  test('auth policy: a rejected ?authPrivateKey strips the key and leaves the normal sign-in page', async (t) => {
    const { call, config, watched, requests } = await openPage(t, {
      ...ON_SIGNIN,
      href: 'https://brand.test/signin?authPrivateKey=pk-live-revoked&returnUrl=%2Fdashboard%2Fstream',
      // What the backend answers a dead key with.
      routes: { [TOKEN]: { status: 401, body: 'Authentication required' } },
    });

    const after = await call(async ({ visit, sessionParams }, settings) => {
      await visit.boot(settings);
      const handled = await sessionParams.handlePrivateKeySignin();
      return { handled, url: location.href, owned: window.__OMEGA_CUSTOM_TOKEN_SIGNIN };
    }, config);
    const { sentTo, printed, notifications, reports } = await watched();

    assert.strictEqual(after.handled, false, 'nobody was signed in: the page keeps its own form');
    assert.deepStrictEqual(requests(AUTH.customToken), [], 'a 401 never reaches firebase');
    assert.strictEqual(after.url, 'https://brand.test/signin?returnUrl=%2Fdashboard%2Fstream', 'the dead key is stripped either way');
    assert.deepStrictEqual(sentTo, [], 'and the visitor stays on /signin');
    assert.strictEqual(after.owned, false, 'navigation control goes back to the policy listener');
    assert.deepStrictEqual(notifications.map(({ danger }) => danger), [true], 'the visitor is told why');
    assert.strictEqual(reports.length, 1);
    assert.strictEqual(reports[0].cause, 'Authentication required');

    const reported = JSON.stringify({ printed, notifications, reports });
    assert.ok(!reported.includes('pk-live-revoked'), 'the key must never reach a log, a notification, or Sentry');
    assert.ok(!reports[0].url.includes('authPrivateKey'), 'the strip runs BEFORE the capture: the url Sentry attaches carries no key');
  });

  // `allowSubdomainAuth: false` keeps sign-in on the brand's own host, `brand.url`'s.
  // The answer is true when the page sends the visitor away.
  const NO_SUBDOMAINS = { allowSubdomainAuth: false };

  async function checkSubdomain(t, { kept = null, ...options }) {
    const { call, config, watched } = await openPage(t, { ...ON_SIGNIN, ...options });
    const sentAway = await call(async ({ omega, visit, sessionParams }, settings, address) => {
      if (address) omega.storage.session.set('returnUrl', address);
      await visit.boot(settings);
      return sessionParams.checkSubdomainAuth();
    }, config, kept);
    return { sentAway, sentTo: (await watched()).sentTo };
  }

  test('auth policy: a brand on a suffix of two labels signs in on its own host', async (t) => {
    const seen = await checkSubdomain(t, {
      href: 'https://example.co.uk/signin', brandUrl: 'https://example.co.uk', authConfig: NO_SUBDOMAINS,
    });

    assert.deepStrictEqual(seen, { sentAway: false, sentTo: [] });
  });

  // The tab's storage stays on the host it leaves, so an address only the tab holds goes in the link too.
  for (const [holder, asked] of [
    ['the address bar', { href: 'https://www.example.co.uk/signin?returnUrl=https%3A%2F%2Fwww.example.co.uk%2Fpricing' }],
    ['the tab alone', { href: 'https://www.example.co.uk/signin', kept: 'https://www.example.co.uk/pricing' }],
  ]) {
    test(`auth policy: a subdomain of the brand's host is sent to that host, the return address in ${holder} moved with it`, async (t) => {
      const seen = await checkSubdomain(t, {
        ...asked,
        brandUrl: 'https://example.co.uk',
        authConfig: NO_SUBDOMAINS,
        routes: { 'GET https://example.co.uk/signin': { abort: true } },
      });

      assert.deepStrictEqual(seen, { sentAway: true, sentTo: ['https://example.co.uk/signin?returnUrl=https%3A%2F%2Fexample.co.uk%2Fpricing'] });
    });
  }

  test('auth policy: a subdomain of the brand\'s host is sent to that host, path and query kept', async (t) => {
    const seen = await checkSubdomain(t, {
      href: 'https://www.example.co.uk/signin?utm_source=mail',
      brandUrl: 'https://example.co.uk',
      authConfig: NO_SUBDOMAINS,
      routes: { 'GET https://example.co.uk/signin': { abort: true } },
    });

    assert.deepStrictEqual(seen, { sentAway: true, sentTo: ['https://example.co.uk/signin?utm_source=mail'] });
  });

  test('auth policy: a brand that lives on a subdomain signs in there, never on the parent site', async (t) => {
    const seen = await checkSubdomain(t, {
      href: 'https://app.brand.test/signin', brandUrl: 'https://app.brand.test', authConfig: NO_SUBDOMAINS,
    });

    assert.deepStrictEqual(seen, { sentAway: false, sentTo: [] });
  });

  test('auth policy: a page on localhost, an IP address or a preview host stays where it is', async (t) => {
    const seen = {};
    for (const origin of ['https://localhost', 'https://192.168.1.20', 'https://example-preview.pages.dev']) {
      seen[origin] = await checkSubdomain(t, {
        href: `${origin}/signin`, brandUrl: 'https://example.co.uk', authConfig: NO_SUBDOMAINS,
      });
    }

    assert.deepStrictEqual(seen, {
      'https://localhost': { sentAway: false, sentTo: [] },
      'https://192.168.1.20': { sentAway: false, sentTo: [] },
      'https://example-preview.pages.dev': { sentAway: false, sentTo: [] },
    });
  });

  test('auth policy: a host whose name only ends like the brand\'s is another site, and its page stays', async (t) => {
    const seen = await checkSubdomain(t, {
      href: 'https://notexample.co.uk/signin', brandUrl: 'https://example.co.uk', authConfig: NO_SUBDOMAINS,
    });

    assert.deepStrictEqual(seen, { sentAway: false, sentTo: [] });
  });

  test('auth policy: a subdomain signs its visitor in when the brand sets no allowSubdomainAuth', async (t) => {
    const seen = await checkSubdomain(t, { href: 'https://www.brand.test/signin' });

    assert.deepStrictEqual(seen, { sentAway: false, sentTo: [] });
  });

  test('auth policy: policy disabled registers no listener and never navigates', async (t) => {
    const { call, watched } = await boot(t, {
      href: 'https://brand.test/vert/iframe',
      policy: 'disabled',
      setUp: ({ omega }) => {
        const { listen } = omega.auth;
        window.__listeners = 0;
        omega.auth.listen = (...args) => {
          window.__listeners += 1;
          return listen.apply(omega.auth, args);
        };
      },
    });

    const listeners = await call(async ({ omega }) => {
      await omega.auth.settled;
      return window.__listeners;
    });

    assert.strictEqual(listeners, 0, 'no auth listener is set up at all');
    assert.deepStrictEqual((await watched()).sentTo, []);
  });

  test('auth policy: a signed-out visitor to a public page stays put', async (t) => {
    const { watched } = await boot(t, { href: 'https://brand.test/pricing', policy: 'public', pagePath: '/pricing' });

    assert.deepStrictEqual((await watched()).sentTo, []);
  });

  test('auth policy: a signed-in user missing a required role is sent to the authenticated destination', async (t) => {
    const { watched } = await boot(t, {
      href: 'https://brand.test/dashboard/admin',
      policy: 'authenticated',
      roles: { admin: true },
      account: SETTLED_ACCOUNT,
    });

    assert.deepStrictEqual((await watched()).sentTo, ['https://brand.test/dashboard/account']);
  });

  // An account that cannot be read says nothing of a role, and the backend guards an admin's data by itself.
  test('auth policy: a page that asks for a role is kept while the account cannot be read, and left once a read says the person has none', async (t) => {
    const { call, config, watched } = await openPage(t, {
      href: 'https://brand.test/dashboard/admin',
      policy: 'authenticated',
      roles: { admin: true },
      pagePath: '/dashboard/admin',
      // Nothing gets through to Firestore, so the client's own read fails
      routes: { ...NETWORK_CHECK, [LISTEN]: { abort: true }, [ACTIVITY]: { json: { agreed: true } } },
    });
    const state = await call(async ({ policy, omega, visit }, settings) => {
      await visit.boot(settings, { account: {}, offline: true });
      policy.default({ omega });
      const { user, stale } = omega.auth.state;
      return { stale, isAdmin: user.roles.admin };
    }, config);
    assert.deepStrictEqual(state, { stale: true, isAdmin: false }, 'the premise: nothing on the page says they are one');
    assert.strictEqual(await happensWithin(t, async () => assert.ok((await watched()).sentTo.length > 0), { timeout: 750, interval: 1 }), false);

    await call(({ visit }, account) => visit.reconnect(account), SETTLED_ACCOUNT);

    await t.waitFor(async () => assert.deepStrictEqual((await watched()).sentTo, ['https://brand.test/dashboard/account']), { timeout: SPAWN_TIMEOUT });
  });

  // A browser that knows the visitor tells whoever draws of the account it saved first. The guard sends
  // away and tells the pixels, so it acts on the server's account alone.
  const ON_ADMIN = { href: 'https://brand.test/dashboard/admin', policy: 'authenticated', roles: { admin: true }, pagePath: '/dashboard/admin' };
  for (const [named, page, kept] of [
    ['a page that asks for a role the saved account has', ON_ADMIN, { roles: { admin: true } }],
    ['a page that asks for a role the saved account has not', ON_ADMIN, {}],
    ['the sign-in page', ON_SIGNIN, {}],
  ]) {
    test(`auth policy: nobody is sent away from ${named}, and no pixel is told who is here, until the record has been read`, async (t) => {
      const visitor = { uid: 'u1', email: 'a@brand.test' };
      const browser = keptSession(visitor);
      const { call, config, watched } = await openPage(t, { ...page, routes: browser.routes });
      await browser.keep(call);
      browser.settle();
      await call(async ({ omega, visit, pixels, policy }, settings, saved) => {
        omega.storage.set('auth', saved);
        pixels.install(['ttq']);
        await visit.boot(settings, { unread: true });
        policy.default({ omega });
        await omega.auth.sessionUser();
      }, config, savedAccount(new User({ ...SETTLED_ACCOUNT, ...kept }, visitor)));
      const isTold = () => call(({ omega }) => omega.bindings.getContext().auth?.saved ?? null);
      await t.waitFor(async () => assert.strictEqual(await isTold(), true, 'the premise: whoever draws has the saved account'), { timeout: SPAWN_TIMEOUT });
      const acts = async () => ({ sentTo: (await watched()).sentTo, identified: await call(({ pixels }) => pixels.told.length) });

      assert.strictEqual(await happensWithin(t, async () => assert.notDeepStrictEqual(await acts(), { sentTo: [], identified: 0 }), { timeout: 750, interval: 1 }), false);

      // The record says nothing of a role
      await call(({ visit }, account) => visit.reconnect(account), SETTLED_ACCOUNT);
      await t.waitFor(async () => assert.deepStrictEqual(await acts(), { sentTo: ['https://brand.test/dashboard/account'], identified: 1 }), { timeout: SPAWN_TIMEOUT });
    });
  }

  // The listener never AWAITs the page's own request (fire-and-forget), so a fresh
  // signup never sits on a loading page for the server round trip. Two states
  // stay apart: a doc not written yet is NORMAL, a rules permission-denied on
  // the account read is a real failure.
  test('auth policy: the page\'s own request never blocks the rest of the listener', async (t) => {
    const { watched, requests } = await boot(t, {
      href: 'https://brand.test/dashboard/admin',
      policy: 'authenticated',
      roles: { admin: true },
      pagePath: '/dashboard/admin',
      account: PENDING_ACCOUNT,
      // One that never answers: awaiting it would strand the listener here.
      routes: { [ACTIVITY]: () => new Promise(() => {}) },
    });

    assert.deepStrictEqual((await watched()).sentTo, ['https://brand.test/dashboard/account'], 'the page moves on without it');
    await t.waitFor(() => assert.strictEqual(requests(ACTIVITY).length, 1, 'and it still goes out'), { timeout: SPAWN_TIMEOUT });
  });

  test('auth policy: a doc that is not written yet keeps the user signed in', async (t) => {
    const { call, watched } = await boot(t, { ...ON_ACCOUNT, account: PENDING_ACCOUNT, routes: { [ACTIVITY]: { json: { agreed: true } } } });
    await call(({ omega }) => omega.auth.settleTerms());
    const { signOuts, notifications, sentTo } = await watched();

    assert.deepStrictEqual(signOuts, [], 'pending is the normal state right after signup');
    assert.deepStrictEqual(notifications, [], 'and nothing to tell the user about');
    assert.deepStrictEqual(sentTo, []);
  });

  test('auth policy: a processed doc with no legal consent is not signed out', async (t) => {
    // Exactly what the deleted consent guard kicked out on.
    const { watched } = await boot(t, {
      ...ON_SIGNIN,
      account: { flags: { signupProcessed: true }, consent: { legal: { status: 'revoked' } } },
    });
    const { signOuts, sentTo } = await watched();

    assert.deepStrictEqual(signOuts, [], 'the page it lands on asks for the agreement');
    assert.deepStrictEqual(sentTo, ['https://brand.test/dashboard/account'], 'the user falls through to the policy');
  });

  test('auth policy: a denied account read signs the user out', async (t) => {
    // The one signal that means a real failure: rules refused the read.
    const { call, watched } = await boot(t, { ...ON_ACCOUNT, account: PENDING_ACCOUNT, denied: true, routes: { [ACTIVITY]: () => new Promise(() => {}) } });
    await call(({ visit }) => visit.heard(2));
    const { signOuts, notifications, sentTo } = await watched();

    assert.strictEqual(signOuts.length, 1);
    assert.deepStrictEqual(notifications, [{ message: 'Couldn\'t load your account. Please sign in again.', danger: true }], 'the user is told, not silently bounced');
    assert.deepStrictEqual(sentTo, [SIGNIN_WITH_RETURN], 'the signout state change owns the navigation: one, to signin');
  });

  // Whether the page may stay is asked at every landing; the person themselves is asked once.
  test('auth policy: a change of the account does not ask a person about notifications a second time', async (t) => {
    let plan = 'basic';
    const { tab } = await authSite(t, {
      // No rest between two questions, which would hide a second one
      brand: { client: { pushNotifications: { config: { timeout: 0 } } } },
      worker: true,
      account: () => ({ subscription: { product: { id: plan }, status: 'active' } }),
    });
    await tab.open('/signin?returnUrl=/pricing');
    await tab.signIn();
    await tab.lands('/pricing');
    const asked = async () => (await tab.pushes()).asked;
    const first = await t.waitFor(async () => {
      const times = await asked();
      assert.ok(times > 0, 'the precondition: this page asks');
      return times;
    }, { timeout: SPAWN_TIMEOUT });
    // What is guarded is that this page takes a person up once: with the mark of their sign-in back
    // in the tab, a page that took them up again would ask
    await tab.forgetsSignIn();
    await tab.page.evaluate(() => { window.__omega.storage.session.set('justSignedIn', true); });

    plan = 'premium';
    assert.strictEqual(await tab.accountChanged(), 'premium', 'the open page has the change');

    assert.strictEqual(await happensWithin(t, async () => assert.ok(await asked() > first), { timeout: 750, interval: 1 }), false);
  });

  // The return leg resolves getRedirectResult INSIDE its own try: a server-side
  // signup rejection (the blocking function's rate limit, a 503 /
  // `auth/error-code:-47`) must never escape to a caller that awaits with no
  // catch after disabling the form, leaving no message and no form.
  test('auth page: a rate-limited OAuth signup shows the reason and gives the form back', async (t) => {
    const { call, config, watched, requests } = await openPage(t, {
      href: 'https://brand.test/signup',
      policy: 'unauthenticated',
      pagePath: '/signup',
      html: `<form id="auth-form">
        <span class="form-initializing-spinner"></span>
        <input type="email" name="email">
        <button type="submit" data-provider="google.com">Google</button>
      </form>`,
      // What the sign-in's 503 says: the code, and nothing else.
      routes: returnFromProvider({ status: 503, json: { error: { code: 503, message: 'ERROR_CODE:-47' } } }),
    });

    await call(async ({ visit, pages }, settings, pending) => {
      Object.entries(pending).forEach(([key, value]) => sessionStorage.setItem(key, value));
      await visit.boot(settings);

      // The form's fields as the boot leaves them, change by change.
      window.__disabled = [];
      const $field = document.querySelector('[name="email"]');
      new MutationObserver(() => window.__disabled.push($field.disabled)).observe($field, { attributeFilter: ['disabled'] });
      pages.default();
    }, config, REDIRECT_PENDING);

    const { notifications } = await t.waitFor(async () => {
      const seen = await watched();
      assert.strictEqual(seen.notifications.length, 1, 'the person is told why the signup failed');
      return seen;
    }, { timeout: SPAWN_TIMEOUT });

    assert.match(notifications[0].message, /^Account creation is temporarily restricted/);
    assert.strictEqual(requests(AUTH.idp).length, 1, 'precondition: the refusal came from the sign-in itself');

    const form = await call(() => ({
      disabled: window.__disabled,
      state: document.querySelector('#auth-form').dataset.formState,
      spinnerGone: document.querySelector('.form-initializing-spinner').classList.contains('d-none'),
      button: document.querySelector('button[type="submit"]').disabled,
    }));
    assert.deepStrictEqual(form, { disabled: [true, false], state: 'ready', spinnerGone: true, button: false }, 'the form is handed back, not left disabled behind spinners');
  });
});

// The console of a page goes along with each error report
describe('auth-console', () => {
  const ADA = { uid: 'uid-of-ada', email: 'ada.lovelace@brand.test' };
  const NAME = 'Ada Lovelace';
  const PICTURE = 'https://pictures.test/portrait.jpg';
  // One word finds both the address and the name
  const PRIVATE = ['lovelace', 'portrait.jpg'];

  // What Google holds of her, whichever way she comes
  const ROUTES = {
    [AUTH.password]: session(ADA),
    [AUTH.customToken]: session(ADA),
    [AUTH.idp]: {
      json: {
        ...session(ADA).json, localId: ADA.uid, email: ADA.email, displayName: NAME, photoUrl: PICTURE, providerId: 'google.com',
        isNewUser: false, rawUserInfo: JSON.stringify({ email: ADA.email, name: NAME, picture: PICTURE }),
      },
    },
    [AUTH.lookup]: { json: { users: [{ localId: ADA.uid, email: ADA.email, displayName: NAME, photoUrl: PICTURE, emailVerified: true }] } },
    [PICTURE]: { body: '' },
  };

  const WAYS = {
    'a password': { address: '/signin', act: (tab) => tab.signIn(ADA.email) },
    'Google by redirect': { address: '/signin', act: (tab) => tab.pressGoogle() },
    'Google by popup': { address: '/signin?authPopup=true', act: (tab) => tab.pressGoogle() },
    'a custom token': { address: '/signin?authCustomToken=a-token', act: () => {} },
    'a private key': { address: '/signin?authPrivateKey=pk-of-ada', act: () => {} },
  };

  for (const [way, { address, act }] of Object.entries(WAYS)) {
    test(`auth console: a sign-in by ${way} says who by the id, and no line holds the address, the name or the picture`, async (t) => {
      const { tab } = await authSite(t, { routes: ROUTES, isShipped: true });
      const printed = await tab.keepPrinted();

      await tab.open(address);
      await act(tab);
      await tab.lands('/');
      await t.waitFor(async () => assert.ok((await printed()).some((line) => line.includes('state changed:') && line.includes(ADA.uid))), { timeout: SPAWN_TIMEOUT });

      const lines = await printed();
      assert.deepStrictEqual(lines.filter((line) => PRIVATE.some((word) => line.toLowerCase().includes(word))), []);
    });
  }

  for (const [page, address, said] of [
    ['a short link', '/login?authCustomToken=the-secret#the-secret', 'Final URL:'],
    ['/app', '/app?path=settings&token=the-secret', 'Deep link constructed:'],
  ]) {
    test(`auth console: ${page} says where it leads, and nothing of what stands behind the \`?\` or the \`#\` of its address`, async (t) => {
      const { tab } = await authSite(t, { routes: ROUTES, isShipped: true });
      const printed = await tab.keepPrinted();

      await tab.open(address);
      const lines = await t.waitFor(async () => {
        const heard = await printed();
        assert.ok(heard.some((line) => line.includes(said)));
        return heard;
      }, { timeout: SPAWN_TIMEOUT });

      assert.deepStrictEqual(lines.filter((line) => line.includes('the-secret')), []);
    });
  }

  test('auth console: an address with no page is printed and reported without what stands behind its `?` or its `#`', async (t) => {
    const { tab } = await authSite(t, { routes: ROUTES, isShipped: true });
    const printed = await tab.keepPrinted();

    await tab.open('/nowhere/?token=the-secret#the-secret');
    // The page takes the slash off and loads again
    const { lines, reports } = await t.waitFor(async () => {
      const heard = { lines: await printed(), reports: await tab.captured() };
      assert.strictEqual(heard.reports.filter((report) => report.includes('404 at')).length, 2);
      return heard;
    }, { timeout: SPAWN_TIMEOUT });

    assert.ok(lines.some((line) => line.includes('Redirecting to')));
    assert.deepStrictEqual([...lines, ...reports].filter((said) => said.includes('the-secret')), []);
  });
});
