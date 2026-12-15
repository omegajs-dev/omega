/**
 * notifications tests: the push module's support gates, permission flow,
 * VAPID resolution, and the localStorage reconciliation that decides whether
 * a browser is really subscribed.
 *
 * The page, its permissions, its service worker and the Firebase app are real.
 * Staged: a visitor's answer at the prompt, and a loader with no messaging to give.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, clientPage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('../lib/door.js');

const ORIGIN = 'https://brand.test';

// A brand whose Firebase app the boot creates; with nobody signed in it asks for nothing.
const WITH_FIREBASE = {
  ...PAGE_CONFIG,
  cloud: { config: { apiKey: 'test-key', projectId: 'test-project', appId: '1:1234567890:web:abc', messagingSenderId: '1234567890' } },
};

const LINK = 'https://brand.test/sale';

// A worker that holds nothing but Firebase's own messaging library, as installed.
const FIREBASE_FILES = Object.fromEntries(['firebase-app-compat.js', 'firebase-messaging-compat.js'].map((file) => [
  `/${file}`, { body: fs.readFileSync(path.join(path.dirname(require.resolve('firebase/package.json')), file), 'utf8') },
]));
const FIREBASE_WORKER = `importScripts(${JSON.stringify(Object.keys(FIREBASE_FILES)).slice(1, -1)});
firebase.initializeApp(${JSON.stringify(WITH_FIREBASE.cloud.config)});
firebase.messaging();`;

/** A page that can push: the Firebase app, a registered worker, and the given permissions. */
async function pushPage(t, permissions, routes = {}) {
  const opened = await clientPage({
    permissions,
    routes: { '/service-worker.js': { body: '' }, ...routes },
    config: { ...WITH_FIREBASE, serviceWorker: { enabled: true } },
  });
  await t.waitFor(async () => assert.ok(await opened.call(({ omega }) => omega.state.serviceWorker !== null)), { timeout: SPAWN_TIMEOUT });
  return opened;
}

// What the storage holds under `notifications`, after <run> on a page over <stored>.
const storedAfter = (call, stored, run) => call(async ({ omega }, seed, source) => {
  if (seed) omega.storage.set('notifications', seed);
  const answer = await omega.notifications[source]({});
  return { answer, stored: omega.storage.get('notifications') ?? null };
}, stored, run);

const STALE = { subscribed: true, token: 'stale-token-12345678' };
const CLEARED = { subscribed: false, token: null };

describe('notifications', () => {
  test('Notifications Module > support gate > needs Notification, a service worker, AND Firebase configured', async () => {
    const isSupported = (call) => call(({ omega }) => omega.notifications.isSupported());

    const bare = await clientPage({ config: PAGE_CONFIG });
    assert.strictEqual(await isSupported(bare.call), false, 'no Firebase app');

    const { call } = await clientPage({ config: WITH_FIREBASE });
    assert.strictEqual(await isSupported(call), true, 'the browser and the app are support enough');
    await call(() => { delete window.Notification; });
    assert.strictEqual(await isSupported(call), false, 'no Notification API');

    const insecure = await clientPage({ url: 'http://insecure.test/', config: WITH_FIREBASE });
    assert.strictEqual(await isSupported(insecure.call), false, 'no service worker on a plain http page');
  });

  test('Notifications Module > support gate > isSubscribed and requestPermission are false without support', async () => {
    const { call } = await clientPage({ permissions: ['notifications'], config: PAGE_CONFIG });
    assert.deepStrictEqual(
      await call(async ({ omega }) => [await omega.notifications.isSubscribed(), await omega.notifications.requestPermission()]),
      [false, false],
    );
  });

  test('Notifications Module > isSubscribed tracks the permission, and requestPermission is true only when the browser grants', async () => {
    const { call, page } = await clientPage({ config: WITH_FIREBASE });
    const allow = (permissions) => page.browserContext().overridePermissions(ORIGIN, permissions);
    const isSubscribed = () => call(({ omega }) => omega.notifications.isSubscribed());
    const requestPermission = () => call(({ omega }) => omega.notifications.requestPermission());

    assert.strictEqual(await isSubscribed(), false, 'nobody was asked yet');

    await allow(['notifications']);
    assert.deepStrictEqual([await isSubscribed(), await requestPermission()], [true, true]);

    await allow([]);
    assert.deepStrictEqual([await isSubscribed(), await requestPermission()], [false, false]);
  });

  test('Notifications Module > initialize > reads the VAPID key from cloud.messaging first, then the firebase.messaging bridge shape, then null', async () => {
    const { call } = await clientPage();
    const keyOf = (config) => call(({ omega }, given) => {
      omega.config = omega._processConfiguration(given);
      omega.notifications.initialize({});
      return omega.notifications._vapidKey;
    }, config);

    const bridge = { messaging: { config: { vapidKey: 'BRIDGE_KEY' } } };
    assert.strictEqual(await keyOf({ cloud: { messaging: { vapidKey: 'CLOUD_KEY' } }, firebase: bridge }), 'CLOUD_KEY');
    assert.strictEqual(await keyOf({ firebase: bridge }), 'BRIDGE_KEY');
    assert.strictEqual(await keyOf({}), null);
  });

  test('Notifications Module > initialize > clears a stored subscription the browser no longer backs, and leaves a granted one alone', async () => {
    const refused = await clientPage({ permissions: [], config: PAGE_CONFIG });
    assert.deepStrictEqual((await storedAfter(refused.call, STALE, 'initialize')).stored, CLEARED);

    const live = { subscribed: true, token: 'live-token-12345678' };
    const granted = await clientPage({ permissions: ['notifications'], config: PAGE_CONFIG });
    assert.deepStrictEqual((await storedAfter(granted.call, live, 'initialize')).stored, live);
  });

  // The ask itself ends in a refusal here (no Firebase app), which the module prints.
  for (const [named, config, asks] of [['a positive', { autoRequest: 5000 }, 1], ['no', {}, 0], ['a zero', { autoRequest: 0 }, 0]]) {
    test(`Notifications Module > initialize > asks ${asks ? 'once, the delay after the first click,' : 'nobody'} with ${named} autoRequest`, async (t) => {
      const { call, page, clock } = await clientPage({ config: PAGE_CONFIG });
      const printed = [];
      page.on('console', (message) => printed.push(message.text()));
      const asked = () => printed.filter((line) => /Auto-requesting/.test(line)).length;
      const click = () => call(() => document.body.click());

      await clock.pause();
      await call(({ omega }, given) => omega.notifications.initialize(given), config);
      await clock.advance(20000);
      assert.strictEqual(asked(), 0, 'a page nobody clicked asks nothing');

      await click();
      await click();
      await clock.advance(4000);
      assert.strictEqual(asked(), 0, 'and neither does the click itself');

      await clock.advance(2000);
      // A line printed after the ask, so what came before it has arrived.
      await call(() => console.log('read to here'));
      await t.waitFor(() => assert.ok(printed.includes('read to here')), { timeout: SPAWN_TIMEOUT });
      assert.strictEqual(asked(), asks);
    });
  }

  test('Notifications Module > when push is unsupported > subscribe refuses, unsubscribe is false, getToken is null, onMessage answers a no-op', async () => {
    const { call } = await clientPage({ permissions: ['notifications'], config: PAGE_CONFIG });
    await assert.rejects(call(({ omega }) => omega.notifications.subscribe()), { message: /Push notifications are not supported/ });

    const seen = await call(async ({ omega }) => {
      const off = await omega.notifications.onMessage(() => {});
      return {
        unsubscribe: await omega.notifications.unsubscribe(),
        token: await omega.notifications.getToken(),
        off: typeof off,
        answer: off() ?? null,
      };
    });
    assert.deepStrictEqual(seen, { unsubscribe: false, token: null, off: 'function', answer: null });
  });

  // Firebase's own worker library takes the push and hands it to the page, since its tab is open.
  // Staged: the push service's delivery, and a notification and its click, the desktop of whoever runs the suite.
  for (const [named, message] of [
    ['its click_action, on a message with a notification', { notification: { title: 'Sale', click_action: LINK } }],
    ['its click_action, on a message of data alone', { data: { title: 'Sale', click_action: LINK } }],
    ['fcmOptions alone, on a message with a notification', { notification: { title: 'Sale' }, fcmOptions: { link: LINK } }],
    ['fcmOptions alone, on a message of data alone', { data: { title: 'Sale' }, fcmOptions: { link: LINK } }],
  ]) {
    test(`Notifications Module > onMessage > a push received with the tab open opens the link of ${named}`, async (t) => {
      const { call, page, requests } = await pushPage(t, ['notifications'], { '/service-worker.js': { body: FIREBASE_WORKER }, ...FIREBASE_FILES, [LINK]: { body: '' } });
      await call(async ({ omega }) => {
        window.shown = [];
        window.Notification = class {
          static permission = 'granted';
          constructor(title) { window.shown.push(Object.assign(this, { title, close: () => {} })); }
        };
        await omega.notifications.onMessage();
      });

      const worker = await (await page.browserContext().waitForTarget((target) => target.type() === 'service_worker')).worker();
      await worker.evaluate((sent) => {
        const push = new PushEvent('push', { data: JSON.stringify({ from: '1', fcmMessageId: 'a-push', ...sent }) });
        self.dispatchEvent(Object.assign(push, { waitUntil: () => {} }));
      }, message);
      await t.waitFor(async () => assert.deepStrictEqual(await call(() => window.shown.map(({ title }) => title)), ['Sale']), { timeout: SPAWN_TIMEOUT });

      await call(() => window.shown[0].onclick(new Event('click')));
      await t.waitFor(() => assert.strictEqual(requests(LINK).length, 1), { timeout: SPAWN_TIMEOUT });
    });
  }

  test('Notifications Module > subscribe > refuses a second concurrent request', async () => {
    const { call } = await clientPage({ permissions: ['notifications'], config: WITH_FIREBASE });
    const errors = await call(async ({ omega }) => {
      const both = await Promise.allSettled([omega.notifications.subscribe(), omega.notifications.subscribe()]);
      return both.map(({ reason }) => reason.message);
    });
    assert.deepStrictEqual(errors, ['Service Worker not registered', 'Subscription request already in progress']);
  });

  // A page whose loader resolves no messaging: no browser that passes the support gate gives that.
  test('Notifications Module > with no messaging handle > subscribe says messaging is missing and releases its latch, getToken is null, onMessage answers a no-op', async (t) => {
    const { call } = await pushPage(t, ['notifications']);
    const seen = await call(async ({ omega }) => {
      omega.loadFirebaseMessaging = async () => null;
      return {
        // Everything else is in place, so the loader's null is the one refusal
        subscribe: await omega.notifications.subscribe().then(() => null, ({ message }) => message),
        latched: omega.notifications._requestInProgress,
        token: await omega.notifications.getToken(),
        off: typeof await omega.notifications.onMessage(() => {}),
      };
    });
    assert.deepStrictEqual(seen, { subscribe: 'Firebase Messaging not initialized', latched: false, token: null, off: 'function' });
  });

  test('Notifications Module > subscribe > refuses without a registered service worker', async () => {
    const { call } = await clientPage({ permissions: ['notifications'], config: WITH_FIREBASE });
    await assert.rejects(call(({ omega }) => omega.notifications.subscribe()), { message: /Service Worker not registered/ });
  });

  test('Notifications Module > subscribe > refuses when the browser has already denied', async (t) => {
    const { call } = await pushPage(t, []);
    await assert.rejects(call(({ omega }) => omega.notifications.subscribe()), { message: /Notification permission denied/ });
  });

  test('Notifications Module > subscribe > asks on first run, and refuses when the answer is not a grant', async (t) => {
    const { call } = await pushPage(t);
    const seen = await call(async ({ omega }) => {
      let asked = 0;
      // A visitor's click on the prompt, which a headless browser shows nobody.
      Notification.requestPermission = async () => { asked += 1; return 'denied'; };
      const before = Notification.permission;
      const error = await omega.notifications.subscribe().then(() => null, ({ message }) => message);
      return { before, asked, error };
    });
    assert.deepStrictEqual(seen, { before: 'default', asked: 1, error: 'Notification permission denied' }, 'the prompt is shown exactly once');
  });

  test('Notifications Module > syncSubscription > clears localStorage when the permission is gone', async () => {
    const { call } = await clientPage({ permissions: [], config: PAGE_CONFIG });
    assert.deepStrictEqual(await storedAfter(call, STALE, 'syncSubscription'), { answer: false, stored: CLEARED });
  });

  test('Notifications Module > syncSubscription > does nothing when the permission is gone and nothing was stored', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    assert.deepStrictEqual(await storedAfter(call, null, 'syncSubscription'), { answer: false, stored: null });
  });

  // This Chrome reaches no push service, so messaging is there and its token cannot be had.
  test('Notifications Module > syncSubscription > clears localStorage when the token can no longer be fetched', async (t) => {
    const { call } = await pushPage(t, ['notifications']);
    assert.deepStrictEqual(await storedAfter(call, STALE, 'syncSubscription'), { answer: false, stored: CLEARED });
  });
});
