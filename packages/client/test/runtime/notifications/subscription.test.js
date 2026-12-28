/**
 * notifications tests: the push module's own switch, its support gates, permission
 * flow, VAPID resolution, and the localStorage reconciliation that decides whether
 * a browser is really subscribed.
 *
 * The page, its permissions, its service worker and the Firebase app are real.
 * Staged: a visitor's answer at the prompt, a loader with no messaging to give,
 * and Google's push service.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, before, after, needs, clientPage, happensWithin, SPAWN_TIMEOUT } = require('../../lib/door.js');
const { startFirebase, AUTH_MODULES } = require('../../lib/emulator.js');
const { pushPage, pushService, PUSH_ON, WITH_FIREBASE, QUESTION } = require('../../lib/push-page.js');

const ORIGIN = 'https://brand.test';

const HOUR = 60 * 60 * 1000;

const LINK = 'https://brand.test/sale';

// A worker that holds nothing but Firebase's own messaging library, as installed.
const FIREBASE_FILES = Object.fromEntries(['firebase-app-compat.js', 'firebase-messaging-compat.js'].map((file) => [
  `/${file}`, { body: fs.readFileSync(path.join(path.dirname(require.resolve('firebase/package.json')), file), 'utf8') },
]));
const FIREBASE_WORKER = `importScripts(${JSON.stringify(Object.keys(FIREBASE_FILES)).slice(1, -1)});
firebase.initializeApp(${JSON.stringify(WITH_FIREBASE.cloud.config)});
firebase.messaging();`;

// What the storage holds under `notifications`, after <run> on a page over <stored>.
const storedAfter = (call, stored, run) => call(async ({ omega }, seed, source) => {
  if (seed) omega.storage.set('notifications', seed);
  const answer = await omega.notifications[source]({});
  return { answer, stored: omega.storage.get('notifications') ?? null };
}, stored, run);

const STALE = { subscribed: true, token: 'stale-token-12345678' };
const CLEARED = { subscribed: false, token: null };

describe('notifications', () => {
  for (const [named, pushNotifications, permissions] of [
    ['a person nobody asked before', { enabled: false }],
    ['the same, the setting written as `false` alone', false],
    ['a person who allowed it before the brand turned it off', { enabled: false }, ['notifications']],
  ]) {
    test(`Notifications Module > with the setting off > nothing is asked, loaded or thrown: ${named}`, async () => {
      const { call } = await pushPage({ permissions, config: { pushNotifications } });

      const seen = await call(async ({ omega, question }) => {
        const errors = [];
        question.standIn({ says: 'granted' });
        console.error = (...args) => { errors.push(args.map(String).join(' ')); };
        return {
          on: omega.notifications.isOn(),
          subscribed: await omega.notifications.subscribe(),
          allowed: await omega.notifications.requestPermission(),
          synced: await omega.notifications.syncSubscription(),
          loaded: omega.firebaseApp.container.getProvider('messaging').isComponentSet(),
          asked: question.timesAsked(),
          errors,
        };
      });

      assert.deepStrictEqual(seen, {
        on: false, subscribed: { subscribed: false, token: null }, allowed: false, synced: false, loaded: false, asked: 0, errors: [],
      });
    });
  }

  test('Notifications Module > support gate > needs Notification, a service worker, AND Firebase configured', async () => {
    const isSupported = (call) => call(({ omega }) => omega.notifications.isSupported());

    const bare = await clientPage({ config: PUSH_ON });
    assert.strictEqual(await isSupported(bare.call), false, 'no Firebase app');

    const { call } = await clientPage({ config: WITH_FIREBASE });
    assert.strictEqual(await isSupported(call), true, 'the browser and the app are support enough');
    await call(() => { delete window.Notification; });
    assert.strictEqual(await isSupported(call), false, 'no Notification API');

    const insecure = await clientPage({ url: 'http://insecure.test/', config: WITH_FIREBASE });
    assert.strictEqual(await isSupported(insecure.call), false, 'no service worker on a plain http page');
  });

  test('Notifications Module > support gate > isSubscribed and requestPermission are false without support', async () => {
    const { call } = await clientPage({ permissions: ['notifications'], config: PUSH_ON });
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

  test('Notifications Module > initialize > reads the VAPID key from cloud.messaging.vapidKey, and null without one', async () => {
    const { call } = await clientPage();
    const keyOf = (config) => call(({ omega }, given) => {
      omega.config = omega._processConfiguration(given);
      omega.notifications.initialize({});
      return omega.notifications._vapidKey;
    }, config);

    assert.strictEqual(await keyOf({ cloud: { messaging: { vapidKey: 'CLOUD_KEY' } } }), 'CLOUD_KEY');
    assert.strictEqual(await keyOf({}), null);
  });

  test('Notifications Module > initialize > clears a stored subscription the browser no longer backs, and leaves a granted one alone', async () => {
    const refused = await clientPage({ permissions: [], config: PUSH_ON });
    assert.deepStrictEqual((await storedAfter(refused.call, STALE, 'initialize')).stored, CLEARED);

    const live = { subscribed: true, token: 'live-token-12345678' };
    const granted = await clientPage({ permissions: ['notifications'], config: PUSH_ON });
    assert.deepStrictEqual((await storedAfter(granted.call, live, 'initialize')).stored, live);
  });

  for (const [named, { config, askedAgo = 0, asks = 0 }] of Object.entries({
    'a positive autoRequest': { config: { autoRequest: 5000 }, asks: 1 },
    'the same in a browser that asked a day ago': { config: { autoRequest: 5000 }, askedAgo: 24 * HOUR },
    'no autoRequest': { config: {} },
    'a zero autoRequest': { config: { autoRequest: 0 } },
  })) {
    test(`Notifications Module > initialize > asks ${asks ? 'once, the delay after the first click,' : 'nobody'} with ${named}`, async (t) => {
      const { call, clock } = await pushPage();
      const asked = () => call(({ question }) => question.timesAsked());
      const click = () => call(() => document.body.click());

      await clock.pause();
      await call(({ omega }, given, ago) => {
        if (ago) omega.storage.set('pushNotifications.timestamp', Date.now() - ago);
        omega.notifications.initialize(given);
      }, config, askedAgo);
      await clock.advance(20000);
      assert.strictEqual(await asked(), 0, 'a page nobody clicked asks nothing');

      await click();
      await click();
      await clock.advance(4000);
      assert.strictEqual(await asked(), 0, 'and neither does the click itself');

      await clock.advance(2000);
      await happensWithin(t, async () => assert.notStrictEqual(await asked(), 0), asks ? { timeout: SPAWN_TIMEOUT } : { timeout: 750, interval: 50 });
      assert.strictEqual(await asked(), asks);
    });
  }

  test('Notifications Module > when push is unsupported > subscribe refuses, unsubscribe is false, getToken is null, onMessage answers a no-op', async () => {
    const { call } = await clientPage({ permissions: ['notifications'], config: PUSH_ON });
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
      const { call, page, requests } = await pushPage({
        permissions: ['notifications'],
        routes: { '/service-worker.js': { body: FIREBASE_WORKER }, ...FIREBASE_FILES, [LINK]: { body: '' } },
      });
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
  test('Notifications Module > with no messaging handle > subscribe says messaging is missing and releases its latch, getToken is null, onMessage answers a no-op', async () => {
    const { call } = await pushPage({ permissions: ['notifications'] });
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

  test('Notifications Module > subscribe > refuses when the browser has already denied', async () => {
    const { call } = await pushPage({ permissions: [] });
    await assert.rejects(call(({ omega }) => omega.notifications.subscribe()), { message: /Notification permission denied/ });
  });

  test('Notifications Module > subscribe > asks on first run, and refuses when the answer is not a grant', async () => {
    const { call } = await pushPage();
    const seen = await call(async ({ omega, question }) => {
      question.standIn({ says: 'denied' });
      const before = Notification.permission;
      const error = await omega.notifications.subscribe().then(() => null, ({ message }) => message);
      return { before, asked: question.timesAsked(), error };
    });
    assert.deepStrictEqual(seen, { before: 'default', asked: 1, error: 'Notification permission denied' }, 'the prompt is shown exactly once');
  });

  test('Notifications Module > syncSubscription > clears localStorage when the permission is gone', async () => {
    const { call } = await clientPage({ permissions: [], config: PUSH_ON });
    assert.deepStrictEqual(await storedAfter(call, STALE, 'syncSubscription'), { answer: false, stored: CLEARED });
  });

  test('Notifications Module > syncSubscription > does nothing when the permission is gone and nothing was stored', async () => {
    const { call } = await clientPage({ config: PUSH_ON });
    assert.deepStrictEqual(await storedAfter(call, null, 'syncSubscription'), { answer: false, stored: null });
  });

  // This Chrome reaches no push service, so messaging is there and its token cannot be had.
  test('Notifications Module > syncSubscription > clears localStorage when the token can no longer be fetched', async () => {
    const { call } = await pushPage({ permissions: ['notifications'] });
    assert.deepStrictEqual(await storedAfter(call, STALE, 'syncSubscription'), { answer: false, stored: CLEARED });
  });
});

// The device's own record, in the suite's own Firestore: the backend counts a subscription off it.
describe('notifications-record', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('notifications'); });
  after(() => firebase?.stop());

  /** A page on the emulators of a brand that has push on, for a visitor who allowed it. */
  const allowedPage = ({ config, ...options } = {}) => firebase.page({
    modules: AUTH_MODULES,
    permissions: ['notifications'],
    ...options,
    config: {
      ...firebase.config,
      pushNotifications: PUSH_ON.pushNotifications,
      cloud: { config: { ...WITH_FIREBASE.cloud.config, ...firebase.config.cloud.config } },
      ...config,
    },
  });

  test('Notifications Module > ask > a visitor who allowed it is subscribed with no question, an hour after the last one', async () => {
    const account = await firebase.account();
    const { html, routes } = pushService(firebase.projectId, `token-of-${account.uid}`);
    const { call } = await allowedPage({
      html,
      routes: { ...routes, '/service-worker.js': { body: '' } },
      config: { serviceWorker: { enabled: true } },
      modules: { ...AUTH_MODULES, question: QUESTION },
    });

    const asked = await call(async ({ omega, auth, question }, given, ago) => {
      question.standIn();
      omega.storage.set('pushNotifications.timestamp', Date.now() - ago);
      await auth.signIn(omega, given);
      await omega.notifications.ask();
      return question.timesAsked();
    }, account, HOUR);

    assert.strictEqual(asked, 0);
    assert.strictEqual((await firebase.read(`notifications/token-of-${account.uid}`))?.owner, account.uid);
  });

  // The token is a trip to Google away, and a sign-in in another tab waits for nobody
  for (const saves of ['subscribe', 'syncSubscription']) {
    test(`Notifications Module > ${saves} > a token that comes while somebody else signs in over the person is saved as the one who comes`, async (t) => {
      const [first, second] = [await firebase.account(), await firebase.account()];
      const token = `token-of-${first.uid}`;
      const { html, routes } = pushService(firebase.projectId, token);
      const registry = Object.keys(routes).find((address) => address.endsWith('/registrations'));
      const { [registry]: handsOut, ...rest } = routes;
      const { promise: arrived, resolve: arrive } = Promise.withResolvers();
      t.after(arrive);
      const { call, requests } = await allowedPage({
        html,
        routes: { ...rest, [`POST ${registry}`]: async () => { await arrived; return handsOut; }, '/service-worker.js': { body: '' } },
        config: { serviceWorker: { enabled: true } },
      });
      await call(async ({ omega, auth }, given, name) => {
        await auth.signIn(omega, given);
        window.saves = auth.callsOf(omega.notifications, '_saveSubscription');
        window.saving = omega.notifications[name]();
      }, first, saves);
      await t.waitFor(() => assert.strictEqual(requests(`POST ${registry}`).length, 1, 'the token is asked for'), { timeout: SPAWN_TIMEOUT });
      await call(async ({ omega, auth }, { email, password }) => {
        window.reads = auth.holdReads(omega);
        await omega.auth.signInWithEmailAndPassword(email, password);
        await auth.until(() => window.reads.count() === 1);
      }, second);

      arrive();
      const saved = await call(async ({ omega, auth }, deviceToken) => {
        // It is about to be saved, and the record of the one who comes is not there yet
        await auth.until(() => window.saves.length === 1);
        window.reads.release();
        await window.saving;
        const { owner } = (await omega.firestore.doc(`notifications/${deviceToken}`).get()).data();
        return { owner, uid: omega.storage.get('notifications').uid };
      }, token);

      assert.deepStrictEqual(saved, { owner: second.uid, uid: second.uid });
    });
  }

  for (const [named, answer] of [
    ['holds the visitor\'s answer on tracking, beside where they came from', { analytics: false, marketing: true, region: 'opt-in' }],
    ['of an app, which asks nobody, says that there is no answer', undefined],
  ]) {
    test(`Notifications Module > the record of a new subscription ${named}`, async () => {
      const account = await firebase.account();
      const { call } = await allowedPage();

      const saved = await call(async ({ omega, auth }, given, consent) => {
        const token = `token-of-${given.uid}`;
        // The website's runtime alone knows the answer
        if (consent) omega.getTrackingConsent = () => consent;
        omega.storage.set('attribution', { first: { page: '/pricing' } });
        await auth.signIn(omega, given);
        // This Chrome reaches no push service, so its token is given here
        omega.notifications.getToken = async () => token;
        await omega.notifications.syncSubscription();
        const { trackingConsent, attribution } = (await omega.firestore.doc(`notifications/${token}`).get()).data();
        return { trackingConsent, attribution };
      }, account, answer);

      assert.deepStrictEqual(saved, { trackingConsent: answer ?? null, attribution: { first: { page: '/pricing' } } });
    });
  }

  for (const [named, savedFor] of [
    ['that gets an owner', () => null],
    ['whose owner refused since', ({ uid }) => uid],
  ]) {
    test(`Notifications Module > the record of a device ${named} takes the answer in effect then, over the one it was saved with, and is written once`, async () => {
      const account = await firebase.account();
      const token = `token-of-${account.uid}`;
      const refused = { analytics: false, marketing: false, region: 'opt-out' };
      await firebase.seed(`notifications/${token}`, { token, owner: savedFor(account), trackingConsent: { analytics: true, marketing: true, region: 'opt-out' } });
      const { call } = await allowedPage();

      const [first, second] = await call(async ({ omega, auth }, given, consent, deviceToken) => {
        omega.getTrackingConsent = () => consent;
        await auth.signIn(omega, given);
        // This Chrome reaches no push service, so its token is given here
        omega.notifications.getToken = async () => deviceToken;
        const sync = async () => {
          await omega.notifications.syncSubscription();
          const { owner, trackingConsent, metadata } = (await omega.firestore.doc(`notifications/${deviceToken}`).get()).data();
          return { owner, trackingConsent, written: metadata?.updated.timestamp };
        };
        return [await sync(), await sync()];
      }, account, refused, token);

      assert.deepStrictEqual({ owner: first.owner, trackingConsent: first.trackingConsent }, { owner: account.uid, trackingConsent: refused });
      assert.deepStrictEqual(second, first);
    });
  }
});
