/**
 * The boot creates the Firebase app and auth only; Firestore and messaging load
 * on first use, each through its one loader. The SDK is the real one, against the
 * suite's own emulators, and it says itself whether a service was loaded: one
 * registers with the app the moment its code runs.
 *
 * Google's push service and its token registry are the staged part: a cloud.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, after, needs, clientPage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('../lib/door.js');
const { LISTEN } = require('@omega.js/devkit/test/firebase-emulator');
const { startFirebase, ACTIVITY } = require('../lib/emulator.js');

const modules = { auth: path.join(__dirname, '..', 'lib', 'page', 'auth.js') };

// Whether each lazy service's SDK has run in the page.
const loaded = (call) => call(({ omega }) => Object.fromEntries(
  ['firestore', 'messaging'].map((name) => [name, omega.firebaseApp.container.getProvider(name).isComponentSet()]),
));

const PRO_DOC = { subscription: { product: { id: 'pro' }, status: 'active' } };

describe('firebase-lazy', () => {
  test('Omega: Firestore and messaging load on first use > should attempt no Firestore load on the account path of a brand with no Firebase config', async () => {
    const { call } = await clientPage({ modules, config: PAGE_CONFIG, routes: { [ACTIVITY]: { json: { agreed: true } } } });
    const seen = await call(async ({ omega, auth }) => {
      const loads = auth.callsOf(omega, 'loadFirebaseFirestore');
      omega.auth._handleAuthStateChange({ uid: 'user-1', email: 'user@test.com', emailVerified: true, providerData: [] });
      await auth.until(() => omega.auth.user.authenticated);
      return { loads: loads.length, denied: omega.auth.state.denied, uid: omega.auth.user.uid };
    });
    assert.deepStrictEqual(seen, { loads: 0, denied: false, uid: 'user-1' }, 'the loader is never asked, and the identity still lands');
  });
});

describe('firebase-lazy, on the emulators', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('lazy-loading'); });
  after(() => firebase?.stop());

  test('Omega: Firestore and messaging load on first use > should load neither Firestore nor messaging while booting a signed-out visitor', async () => {
    const { call, requests } = await firebase.page({ modules });
    await call(({ omega }) => omega.auth.settled);

    assert.deepStrictEqual(await loaded(call), { firestore: false, messaging: false });
    assert.deepStrictEqual(requests(LISTEN), []);
  });

  test('Omega: Firestore and messaging load on first use > should answer isSupported() true with messaging not loaded, then load it once on subscribe', async (t) => {
    const account = await firebase.account();
    const token = 'fcm-token-12345678';
    const { call, page, requests } = await firebase.page({
      modules,
      routes: {
        '/service-worker.js': { body: '' },
        'https://firebaseinstallations.googleapis.com/v1/projects/demo-omega-client-lazy-loading/installations': {
          json: { fid: 'c1234567890123456789_A', refreshToken: 'refresh', authToken: { token: 'install-token', expiresIn: '604800s' } },
        },
        'https://fcmregistrations.googleapis.com/v1/projects/demo-omega-client-lazy-loading/registrations': { json: { token } },
      },
      config: {
        ...firebase.config,
        cloud: { config: { ...firebase.config.cloud.config, appId: '1:1234567890:web:abc', messagingSenderId: '1234567890' } },
        serviceWorker: { enabled: true },
        pushNotifications: { enabled: true, config: { autoRequest: 0 } },
      },
    });
    await t.waitFor(async () => assert.ok(await call(({ omega }) => omega.state.serviceWorker !== null)), { timeout: SPAWN_TIMEOUT });

    assert.strictEqual(await call(({ omega }) => omega.notifications.isSupported()), true, 'service worker, push and the Firebase app are support enough');
    assert.strictEqual((await loaded(call)).messaging, false, 'and answering loaded nothing');

    // Only now does the visitor allow it: a boot that finds it allowed listens for pushes, which loads messaging
    await page.browserContext().overridePermissions(new URL(page.url()).origin, ['notifications']);

    const seen = await call(async ({ omega, auth }, given) => {
      const endpoint = 'https://push.test/subscription';
      PushManager.prototype.subscribe = async () => ({ endpoint, getKey: () => new Uint8Array([1, 2, 3]).buffer });
      await auth.signIn(omega, given);
      return {
        result: await omega.notifications.subscribe(),
        again: await omega.notifications.getToken(),
        one: await omega.loadFirebaseMessaging() === await omega.loadFirebaseMessaging(),
        saved: (await omega.firestore.doc('notifications/fcm-token-12345678').get()).data().owner,
      };
    }, account);

    assert.deepStrictEqual(seen, { result: { subscribed: true, token }, again: token, one: true, saved: account.uid });
    assert.strictEqual((await loaded(call)).messaging, true, 'the subscribe loaded messaging');
    assert.strictEqual(requests('POST /v1/projects/demo-omega-client-lazy-loading/registrations').length, 1, 'and a later reader registers nothing new');
  });

  test('Omega: Firestore and messaging load on first use > should resolve the messaging loader to null where the browser has no push support', async () => {
    const { call } = await firebase.page();
    const answer = await call(({ omega }) => {
      delete window.PushManager;
      return omega.loadFirebaseMessaging();
    });
    assert.strictEqual(answer, null);
    assert.strictEqual((await loaded(call)).messaging, false, 'and no messaging was loaded');
  });

  test('Omega: Firestore and messaging load on first use > should read a signed-in account through the one Firestore loader, on the emulator of the local stack', async () => {
    const account = await firebase.account({ doc: PRO_DOC });
    const { call, requests } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }, given) => {
      // Two callers asking at once, before anything has read
      const first = omega.loadFirebaseFirestore();
      const second = omega.loadFirebaseFirestore();
      const db = await first;

      const loads = auth.callsOf(omega, 'loadFirebaseFirestore');
      await auth.signIn(omega, given);
      await omega.firestore.doc(`users/${given.uid}`).get();
      return {
        one: first === second && await omega.loadFirebaseFirestore() === db && omega.firestore._db === db,
        asked: loads.length >= 2,
        host: db.toJSON().settings.host,
        plan: omega.auth.user.plan,
        denied: omega.auth.state.denied,
      };
    }, account);

    const { firestore: port } = firebase.config.dev.ports;
    assert.deepStrictEqual(seen, { one: true, asked: true, host: `127.0.0.1:${port}`, plan: 'pro', denied: false });
    const addresses = requests(LISTEN).map(({ url }) => new URL(url).host);
    assert.deepStrictEqual([...new Set(addresses)], [`127.0.0.1:${port}`], 'connected before the first read, at the resolved port');
  });

  // A rejection nobody takes fails the case by itself
  test('Omega: Firestore and messaging load on first use > should hand a failed load to the error callback of onSnapshot, for a record and for a query', async () => {
    const { auth } = firebase.config.dev.ports;
    const { call } = await firebase.page({ modules, config: { ...firebase.config, dev: { ports: { auth } } } });

    const told = await call(async ({ omega, auth: page }) => {
      const failureOf = (followed) => new Promise((resolve) => {
        followed.onSnapshot(() => resolve('a snapshot'), (error) => resolve(error.message));
      });
      const { firestore } = omega;
      const failures = [await failureOf(firestore.doc('users/user-1')), await failureOf(firestore.collection('users').where('uid', '==', 'user-1'))];
      await page.turn();
      return failures;
    });

    told.forEach((message) => assert.match(message, /dev port for `firestore`/));
  });

  test('Omega: Firestore and messaging load on first use > should never call back a follow that was stopped before Firestore had loaded, for a record and for a query', async () => {
    // Signed out, so nothing has loaded Firestore yet, and the rules refuse each of these
    const { call } = await firebase.page({ modules });
    const seen = await call(async ({ omega, auth }) => {
      const { firestore } = omega;
      const calls = [];
      const follow = (followed) => followed.onSnapshot(() => calls.push('a snapshot'), () => calls.push('an error'));
      [firestore.doc('users/user-1'), firestore.collection('users').where('uid', '==', 'user-1')].map(follow).forEach((stop) => stop());

      // An answer on the one stream: what either was told would have come ahead of it
      const refusal = await firestore.doc('users/user-2').get().then(() => null, ({ code }) => code);
      await auth.turn();
      return { calls, refusal };
    });

    assert.deepStrictEqual(seen, { calls: [], refusal: 'permission-denied' });
  });

  test('Omega: Firestore and messaging load on first use > should not cache a failed Firestore load: the next call retries and resolves', async () => {
    const { auth, firestore } = firebase.config.dev.ports;
    const { call } = await firebase.page({ config: { ...firebase.config, dev: { ports: { auth } } } });

    // A stack that resolved no Firestore port fails the load by name
    await assert.rejects(call(({ omega }) => omega.loadFirebaseFirestore()), { message: /dev port for `firestore`/ }, 'the first caller gets the failure');

    const seen = await call(async ({ omega }, port) => {
      window.__OMEGA_DEV_PORTS__ = { firestore: port };
      const db = await omega.loadFirebaseFirestore();
      return { host: db.toJSON().settings.host, kept: await omega.loadFirebaseFirestore() === db };
    }, firestore);
    assert.deepStrictEqual(seen, { host: `127.0.0.1:${firestore}`, kept: true }, 'a second call retries, and the success is the one kept');
  });
});
