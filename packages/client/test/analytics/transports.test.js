/**
 * analytics tests: each runtime's transport, over the real client in a page. What
 * the Measurement Protocol sends is read off the page's trap, which answers
 * Google's collector itself; the page's `gtag` and desktop's IPC bridge are recorders.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { v5: uuidv5 } = require('uuid');
const { clientConfig } = require('@omega.js/config');
const { describe, test, clientPage, PAGE_CONFIG, SRC } = require('../lib/door.js');

const modules = {
  analytics: path.join(SRC, 'modules', 'analytics.js'),
  page: path.join(__dirname, '..', 'lib', 'page', 'analytics.js'),
};

const COLLECT = 'https://www.google-analytics.com/mp/collect';

// A production page of each runtime, its brand's project the identity namespace.
const WEB = { ...PAGE_CONFIG, environment: 'production', brand: { id: 'proj-x' } };
const ELECTRON = { ...WEB, runtime: 'electron', analytics: { providers: { google: { id: 'G-TESTONLY', secret: 'test-secret' } } } };
const EXTENSION = { ...ELECTRON, runtime: 'browser-extension' };

const NAMESPACE = uuidv5('proj-x', uuidv5.URL);

/** A page of one runtime, and `posts()`: the body of every Measurement Protocol post made by now, those read before left out. */
async function analyticsPage({ routes, ...options } = {}) {
  const opened = await clientPage({ ...options, modules, routes: { '/flush': { body: '' }, ...routes } });
  let read = 0;
  return {
    ...opened,
    async posts() {
      // Asked for last and answered, so every post made before it is on the record
      await opened.call(async () => { await fetch(`${location.origin}/flush`); });
      const all = opened.requests(COLLECT);
      const fresh = all.slice(read);
      read = all.length;
      return fresh.map(({ body, query }) => ({ ...body, query }));
    },
  };
}

const boot = (call, config) => call(async ({ omega }, given) => { await omega.initialize(given); }, config);
const fire = (call, ...args) => call(({ omega }, given) => { omega.analytics.event(...given); }, args);
const namesOf = (posts) => posts.flatMap(({ events }) => events.map(({ name }) => name));

/** Boot a page with a preload's bridge in its config, kept as `window.bridge`. */
const bootBridged = (call, config) => call(async ({ omega, page }, given) => {
  window.bridge = page.bridge();
  await omega.initialize({ ...given, analyticsBridge: window.bridge });
}, config);

describe('analytics', () => {
  test('Analytics Module > dev mode logs events without posting; production posts; no config is inert', async () => {
    const dev = await analyticsPage({ config: { ...ELECTRON, environment: 'development' } });
    await fire(dev.call, 'app_launch');
    assert.deepStrictEqual(await dev.posts(), [], 'dev mode must never hit the Measurement Protocol');

    const production = await analyticsPage({ config: ELECTRON });
    const [launch] = await production.posts();
    assert.deepStrictEqual(launch.query, { measurement_id: 'G-TESTONLY', api_secret: 'test-secret' }, 'the config credentials ride the request');

    const { analytics, ...withoutProviders } = ELECTRON;
    const bare = await analyticsPage({ config: withoutProviders });
    assert.strictEqual(await bare.call(({ omega }) => omega.analytics.initialized), false, 'no config → no analytics, no fallback creds');
  });

  test('Analytics Module > identity: uuidv5 client_id/user_id in the project namespace (desktop convention), the same on every visit', async () => {
    const { call, page, load, posts } = await analyticsPage({ config: ELECTRON });
    const deviceId = await call(() => localStorage.getItem('_omega_device_id'));
    const [first] = await posts();
    assert.strictEqual(first.client_id, uuidv5(deviceId, NAMESPACE), 'client_id = uuidv5(deviceId, ns)');

    await page.reload();
    await load(modules);
    await boot(call, ELECTRON);
    const [second] = await posts();
    assert.strictEqual(second.client_id, first.client_id, 'stable across instances');

    // user_id = uuidv5(uid, ns): the raw uid never leaves the device.
    await call(({ omega }) => omega.analytics.setUserId('firebase-uid-1'));
    await fire(call, 'app_launch');
    const [signedIn] = await posts();
    assert.strictEqual(signedIn.user_id, uuidv5('firebase-uid-1', NAMESPACE), 'payload carries the hashed user_id');
    assert.strictEqual(signedIn.client_id, first.client_id);

    // Logout clears it, and user properties ride wrapped as { value }
    const userId = await call(({ omega }) => {
      omega.analytics.setUserId(null);
      omega.analytics.setUserProperties({ plan: 'premium' });
      return omega.analytics.userId;
    });
    assert.strictEqual(userId, null);
    await fire(call, 'app_launch');
    const [signedOut] = await posts();
    assert.strictEqual('user_id' in signedOut, false);
    assert.deepStrictEqual(signedOut.user_properties, { plan: { value: 'premium' } });
  });

  // An insecure origin: `crypto.getRandomValues` is there, `crypto.randomUUID` is NOT
  test('Analytics Module > the device id is storage-backed and always a real UUID, on a plain http page too', async () => {
    const { call, page, load } = await analyticsPage({ url: 'http://insecure.test/', config: WEB });
    const seen = () => call(({ omega }) => ({
      randomUUID: typeof crypto.randomUUID, stored: localStorage.getItem('_omega_device_id'), clientId: omega.analytics.clientId,
    }));
    const first = await seen();
    assert.strictEqual(first.randomUUID, 'undefined');
    assert.match(first.stored, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'a UUID even with no crypto.randomUUID to make one');

    // Persisted, so the next boot on this browser is the same GA client
    await page.reload();
    await load(modules);
    await boot(call, WEB);
    assert.deepStrictEqual(await seen(), first, 'the stored id is never re-derived');
  });

  test('Analytics on web (gtag delegation) > web events delegate to the page gtag, on a brand with no google id; the Measurement Protocol stays off web', async () => {
    const { call, posts } = await analyticsPage();
    // No measurement id, no secret: the gtag config is page-side (web core
    // foot.html emits it), and the api_secret must never reach a page
    const seen = await call(async ({ omega, page }, config) => {
      const calls = page.gtagCalls();
      await omega.initialize(config);
      const atBoot = calls.length;
      omega.analytics.event('vert_click', { vert_id: 'omega-promo', vert_lane: 'promo' });
      const fired = calls.slice(atBoot);
      // gtag absent (blocked, or consent not granted so the loader never
      // injected it) → silent no-op, never a throw and never a fallback
      delete window.gtag;
      omega.analytics.event('vert_click');
      return { initialized: omega.analytics.initialized, atBoot, fired };
    }, WEB);

    assert.strictEqual(seen.initialized, true, 'web initializes without an id or a secret');
    assert.strictEqual(seen.atBoot, 0, 'the page gtag config already fired the page_view, so no second one');
    assert.strictEqual(seen.fired.length, 1, 'the event reaches the page gtag');
    const [command, name, params] = seen.fired[0];
    assert.deepStrictEqual([command, name], ['event', 'vert_click'], 'the catalog decides the native name');
    assert.deepStrictEqual([params.vert_id, params.vert_lane], ['omega-promo', 'promo'], 'caller params ride along');
    assert.strictEqual(params.page_location, 'https://brand.test/', 'page data merges in');
    assert.deepStrictEqual(await posts(), [], 'web must never post to the Measurement Protocol, nor fall back to it');
  });

  test('Analytics on web (gtag delegation) > a secret handed in anyway is dropped on the floor, never stored', async () => {
    const { call } = await analyticsPage({ config: { ...ELECTRON, runtime: null } });
    assert.strictEqual(await call(({ omega }) => omega.analytics.secret), null, 'the api_secret is never read on web');
  });

  // An Electron window sets no config.runtime, so a desktop renderer resolves as the WEB
  // runtime: the bridge, not the runtime name, is what makes this client a forwarder.
  for (const [named, config] of [['bridged renderer', { ...ELECTRON, runtime: null }], ['bridged electron-runtime client', ELECTRON]]) {
    test(`Analytics in desktop's renderer (one sender, reached over IPC) > a ${named} forwards every event to main and never sends one itself`, async () => {
      const { call, posts } = await analyticsPage();
      await bootBridged(call, config);
      const seen = await call(({ omega: { analytics } }) => {
        analytics.event('vert_click', { vert_id: 'omega-promo' });
        analytics.setUserProperties({ plan: 'premium' });
        // Main's auth bridge fires login/logout off the same Firebase user, so a
        // bridged renderer firing its own would double-count every sign-in.
        analytics.handleAuthChange({ uid: 'uid-1', providerId: 'google' });
        const { initialized, secret, clientId } = analytics;
        return { own: { initialized, secret, clientId }, crossed: window.bridge.crossed };
      });

      assert.deepStrictEqual(seen.own, { initialized: true, secret: null, clientId: null }, 'no Measurement Protocol secret is held in a renderer, and no second device id minted');
      assert.deepStrictEqual(seen.crossed, {
        events: [{ name: 'vert_click', params: { vert_id: 'omega-promo' } }],
        properties: [{ plan: 'premium' }],
      }, 'the canonical name, the caller params and the raw properties are all that cross; main owns the page context and the login');
      assert.deepStrictEqual(await posts(), []);
    });
  }

  test('Analytics in desktop\'s renderer (one sender, reached over IPC) > an unknown name never leaves the renderer: development throws at the call site, production skips it', async () => {
    const development = await analyticsPage();
    await bootBridged(development.call, { ...WEB, environment: 'development' });
    await assert.rejects(fire(development.call, 'signup-completed!'), { message: /Unknown analytics event/ }, 'dev throws at the call site');

    const production = await analyticsPage();
    await bootBridged(production.call, WEB);
    await fire(production.call, 'signup-completed!');

    for (const { call } of [development, production]) {
      assert.deepStrictEqual(await call(() => window.bridge.crossed.events), [], 'nothing crossed to main');
    }
  });

  test('Analytics in desktop\'s renderer (one sender, reached over IPC) > a forward never throws at the caller', async () => {
    const { call } = await analyticsPage();
    const initialized = await call(async ({ omega, page }, config) => {
      await omega.initialize({ ...config, analyticsBridge: page.unclonable });
      omega.analytics.event('vert_click', { vert_id: 'x' });
      omega.analytics.setUserProperties({ plan: 'premium' });
      return omega.analytics.initialized;
    }, WEB);
    assert.strictEqual(initialized, true);
  });

  // The preload's surface carries setUserProperties and NO setUserId: main's
  // auth bridge flips user_id off the same Firebase user, so identity is the
  // one thing this bridge does not carry.
  test('Analytics in desktop\'s renderer (one sender, reached over IPC) > identity is main\'s: a renderer-side setUserId raises instead of no-opping', async () => {
    const { call } = await analyticsPage();
    await bootBridged(call, WEB);
    await assert.rejects(
      call(({ omega }) => omega.analytics.setUserId('firebase-uid-1')),
      { message: /the main process owns identity/ },
      'a renderer that sets an id nothing would ever read must say so',
    );
    assert.strictEqual(await call(({ omega }) => omega.analytics.userId), null, 'and nothing was stored on the way out');
  });

  test('Analytics in desktop\'s renderer (one sender, reached over IPC) > the seam is the host\'s injected config value alone: a global can never bridge a page', async () => {
    const { call } = await analyticsPage({ config: WEB });
    // A page carrying a `window.desktop.analytics` (a brand's own script, an extension, a
    // stray global) bridges nothing, so a brand's analytics can never be routed into a void.
    const seen = await call(({ omega, page }) => {
      const calls = page.gtagCalls();
      window.desktop = { analytics: page.unclonable };
      omega.analytics.event('vert_click', { vert_lane: 'promo' });
      return { planted: omega._resolveAnalyticsBridge(), calls: calls.map(([command, name]) => [command, name]) };
    });
    assert.deepStrictEqual(seen, { planted: null, calls: [['event', 'vert_click']] }, 'the event still reaches the page gtag');

    // A host that injects a broken surface is a broken host: loud, never a
    // quiet fall back to the sender a desktop renderer must not have.
    await assert.rejects(call(({ omega }) => {
      omega.config = { analyticsBridge: { pageview: () => {} } };
      omega._resolveAnalyticsBridge();
    }), { message: /carries no event\(\)/ }, 'a malformed injection raises');
  });

  test('Analytics rides the shared catalog > the catalog decides the name, and an unknown one is never posted', async () => {
    const { call, posts } = await analyticsPage({ config: ELECTRON });
    await posts();

    // A canonical name posts under the GA4 mapping's NATIVE name
    await fire(call, 'screen_view', { screen_name: 'settings' });
    assert.deepStrictEqual(namesOf(await posts()), ['screen_view']);

    // A name no catalog entry declares is a programmer error: production logs
    // and skips it rather than shipping junk into the property
    await fire(call, 'signup-completed!');
    assert.deepStrictEqual(await posts(), [], 'an uncatalogued name is never posted');
  });

  test('Analytics rides the shared catalog > the Measurement Protocol answers false for a provider whose row has none', async () => {
    // The host carries the build's bake as a real one does
    const baked = clientConfig({ analytics: { providers: { google: { id: 'G-TESTONLY' } } } });
    const { call, posts } = await analyticsPage({ config: { ...baked, ...EXTENSION } });
    await posts();

    // sign_up maps every provider, so each descriptor reaches the client's transport
    const outcomes = await call(({ analytics }) => Object.fromEntries(
      analytics.analytics.event('sign_up', { method: 'email' }).results.map(({ descriptor, outcome }) => [descriptor.provider, outcome]),
    ));
    assert.deepStrictEqual(outcomes, { google: 'sent', meta: 'blocked (no global)', tiktok: 'blocked (no global)' }, 'only the provider whose row has a Measurement Protocol is delivered');
    assert.deepStrictEqual(namesOf(await posts()), ['sign_up'], 'one post, under the GA4 name');
  });

  test('Analytics rides the shared catalog > login/logout fire off auth change on the runtimes that own them', async () => {
    const extension = await analyticsPage({ config: EXTENSION });
    await extension.posts();
    // A Firebase user's own `providerId` is always this word, whatever way they sign in
    const signIn = (call, providerData = []) => call(({ omega }, given) => omega.analytics.handleAuthChange({ uid: 'uid-1', providerId: 'firebase', providerData: given }), providerData);

    await signIn(extension.call);
    const signedIn = await extension.posts();
    assert.deepStrictEqual(namesOf(signedIn), ['login'], 'signing in fires login');
    assert.ok(!JSON.stringify(signedIn).includes('uid-1'), 'the raw uid is nowhere in it: `user_id` is the derived one');
    await signIn(extension.call);
    assert.deepStrictEqual(await extension.posts(), [], 'a repeat callback for the same session fires nothing');

    // How they sign in is the first provider of the account, in the website's words
    for (const [providers, method] of [[['password', 'google.com'], 'email'], [['google.com'], 'google.com'], [[], undefined]]) {
      await extension.call(({ omega }) => omega.analytics.handleAuthChange(null));
      await signIn(extension.call, providers.map((providerId) => ({ providerId })));
      const [{ events: [{ params }] }] = await extension.posts();
      assert.strictEqual(params.method, method, `an account with ${providers.join(' and ') || 'no provider'}`);
    }

    // `logout` is in the catalog with NO provider mapping (a logout is not
    // an ad signal, and GA4 reads the session end on its own), so the proof
    // that it FIRED is the facade's dev line, not a delivery.
    const dev = await analyticsPage({ config: { ...EXTENSION, environment: 'development' } });
    await signIn(dev.call);
    const seen = await dev.call(({ omega, page }) => {
      const lines = ['log', 'info', 'debug'].map((method) => page.callsOf(console, method));
      omega.analytics.handleAuthChange(null);
      return { lines: lines.flat().map((args) => args.join(' ')), userId: omega.analytics.userId };
    });
    assert.ok(seen.lines.some((line) => line.includes('logout → ')), 'signing out fires logout');
    assert.strictEqual(seen.userId, null, 'and the identity is cleared');
  });

  // Web's auth pages own login (they know the METHOD), so the shared
  // wiring stays out of their way: identity still follows auth.
  test('Analytics rides the shared catalog > web fires no login of its own, and still sends the identity', async () => {
    const { call, posts } = await analyticsPage({ config: WEB });
    const calls = await call(({ omega, page }) => {
      const commands = page.gtagCalls();
      omega.analytics.handleAuthChange({ uid: 'uid-1', providerId: 'google' });
      return commands;
    });
    assert.deepStrictEqual(calls, [['set', { user_id: uuidv5('uid-1', NAMESPACE) }]], 'never double-fires the login the auth page already counted');
    assert.deepStrictEqual(await posts(), []);
  });

  // Every open of a popup is a fresh top-level context. chrome.storage.local
  // survives its close; sessionStorage does not, and that difference is why the
  // session cannot live there.
  test('Analytics session id in an extension context > a reopened popup rejoins the live session, and rotates after 30 idle minutes', async () => {
    const { call, page, load, posts } = await analyticsPage();
    const open = async () => {
      await call(async ({ omega, page: helpers }, config) => {
        sessionStorage.clear();
        helpers.giveExtensionStorage();
        await omega.initialize(config);
      }, EXTENSION);
      const [launch] = await posts();
      assert.strictEqual(launch.events[0].name, 'page_view', 'an open fires its launch page_view');
      return launch.events[0].params.session_id;
    };
    const reopen = async () => {
      await page.reload();
      await load(modules);
      return open();
    };

    const first = await open();
    const kept = await call(({ page: helpers }) => ({ extension: helpers.extensionStore()._ga_session_id.id, tab: sessionStorage.getItem('_ga_session_id') }));
    assert.deepStrictEqual(kept, { extension: first, tab: null }, 'the session lands in chrome.storage, never the storage a popup close wipes');

    // Reopened seconds later: same session, because GA4 counts one visit
    assert.strictEqual(await reopen(), first, 'a reopened popup rejoins the session it left');

    // 31 minutes idle: GA4's window has closed, so the next open is a new visit.
    const idleSince = Date.now() - (31 * 60 * 1000);
    await call(async (loaded, session) => { await window.chrome.storage.local.set({ _ga_session_id: session }); }, { id: `${idleSince}`, lastActive: idleSince });
    assert.notStrictEqual(await reopen(), `${idleSince}`, 'a session idle past 30 minutes rotates');
  });
});
