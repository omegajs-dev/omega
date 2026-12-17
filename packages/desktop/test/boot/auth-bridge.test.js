// The renderer's auth bridge (`_wireAuthBridge`) end to end: the built main view in a
// real window, its real preload, and main's real lib/auth.js handlers over real IPC.
// The window signs in for real on the suite's own Auth and Firestore emulators and reads
// its account there. Main's `_firebaseAuth` and the window's `stageSession` counters are
// staged: they stand in for the custom-token round trip with the backend, which crosses
// desktop and backend and is the root desktop auth lane's (test/e2e/desktop-auth.serial.test.js).
// `shell.openExternal` (the developer's browser) and the page's `confirm` (a person at a
// dialog) are the other two stand-ins.

const assert = require('node:assert/strict');
const { describe, before, after, inApp, fixtureOnly, needs, applyEnv } = require('@omega.js/desktop/test');
const { startFirebase } = require('../../dist/vendor/devkit/test/firebase-emulator.js');
const { WAKEUP_ROUTE } = require('@omega.js/client/modules/request.js');

const RULES = "rules_version = '2'; service cloud.firestore { match /databases/{db}/documents { match /users/{uid} { allow read: if request.auth.uid == uid; } } }";
const DOCUMENT = { subscription: { product: { id: 'premium' }, status: 'active' } };
const PROFILE = { displayName: 'Abc', photoURL: 'https://example.com/a.png' };

// The fixture's main view hands its instance to the window, which a real target's does not.
describe('renderer auth bridge: the window, the preload and main\'s own handlers', { skip: fixtureOnly() || needs('firebase', 'java') }, () => {
  let firebase = null;
  // Node's copy, which the checks read; the app reads the same account from OMEGA_TEST_AUTH_BRIDGE.
  let signedUp = null;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-desktop-auth-bridge', prefix: 'omega-desktop-auth-bridge-', rules: RULES });
    signedUp = await firebase.account({ doc: DOCUMENT, displayName: PROFILE.displayName, photoUrl: PROFILE.photoURL });
    applyEnv({ OMEGA_TEST_AUTH_BRIDGE: JSON.stringify({ config: firebase.config, account: signedUp }) });
  });
  after(() => firebase?.stop());

  inApp('boot', ({ test, before, after, waitFor, omega, require }) => {
    const opened = [];   // every URL main handed the system browser
    const pings = [];    // every request the window sent the local API
    let api = null;
    let windows = 0;
    let bridge = null;   // the suite's emulators and account, as Node's before handed them on

    before(async () => {
      bridge = JSON.parse(process.env.OMEGA_TEST_AUTH_BRIDGE);
      require('electron').shell.openExternal = async (url) => { opened.push(url); };
      api = require('http').createServer((request, response) => {
        pings.push(request.url);
        response.end('{}');
      });
      await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
      omega.config.dev = { ports: { website: 4000 } };
      // The app's own main window asks main too: let it finish, then close it, so each
      // case's window is the only one a broadcast of main's reaches.
      const main = await waitFor(() => omega.windows.get('main'));
      await waitFor(() => !main.webContents.isLoading() && main.webContents.executeJavaScript('Boolean(window.__omegaInstance?.shell)'));
      main.destroy();
    });
    after(() => new Promise((resolve) => {
      api.closeAllConnections();
      api.close(resolve);
    }));

    /**
     * Run `fn` with a fresh window on the main view and what main's auth handlers were
     * asked and answered. `main` is main's staged session, signed out while the window
     * boots so its first sync is due nothing; a case signs it in by setting `main.currentUser`.
     * `page(code, ...args)` runs a function in the window.
     */
    async function withWindow(fn) {
      const { auth } = omega;
      const saved = { ...auth };
      const heard = { syncs: [], pushes: [], signOuts: 0 };
      const main = { currentUser: null };
      auth._firebaseAuth = main;
      auth._handleSyncRequest = async (contextUid) => {
        const answer = await saved._handleSyncRequest(contextUid);
        heard.syncs.push({ contextUid, answer });
        return answer;
      };
      auth._handleAccountResolved = (payload) => {
        heard.pushes.push(payload);
        return saved._handleAccountResolved(payload);
      };
      auth._handleSignOut = () => {
        heard.signOuts += 1;
        return saved._handleSignOut();
      };

      windows += 1;
      const win = await omega.windows.create(`auth-bridge-${windows}`, { view: 'main', show: false, persistBounds: false });
      const page = (code, ...args) => win.webContents.executeJavaScript(`(${code})(...${JSON.stringify(args)})`, true);
      try {
        // The view's entry initializes its own instance, the bridge wired before the shell.
        await waitFor(() => page(() => Boolean(window.__omegaInstance?.shell)));
        return await fn({ page, heard, main });
      } finally {
        win.destroy();
        Object.assign(auth, saved);
      }
    }

    // Stage the window's own Firebase session and count its local sign-ins and sign-outs.
    const stageSession = (user) => {
      const instance = window.__omegaInstance;
      window.__local = { signIns: 0, signOuts: 0 };
      instance._firebaseAuth = { currentUser: user };
      instance.auth.signInWithCustomToken = async () => { window.__local.signIns += 1; };
      instance.auth.signOut = async () => { window.__local.signOuts += 1; };
    };

    // A real click on a trigger the page carries.
    const click = (className) => {
      const button = document.createElement('button');
      button.className = className;
      document.body.appendChild(button);
      button.click();
    };

    const notice = () => document.querySelector('.alert')?.textContent || null;

    test('a window that opens signed out asks main with a null uid, once', async () => {
      return withWindow(async ({ heard }) => heard.syncs.map(({ contextUid }) => contextUid));
    }, (value) => assert.deepStrictEqual(value, [null]));

    // Main answers a sync-request that needs a token by POSTing /omega/user/token, the
    // app's first backend call, on a function that is cold at every launch. The ping goes
    // out before the bridge waits on anything, so the cold start burns down while auth settles.
    test('the bridge warms the backend first, then syncs', async () => {
      return withWindow(async ({ page }) => {
        const before = pings.length;
        const timeline = await page(async (hosting) => {
          const instance = window.__omegaInstance;
          const order = [];
          const { request, desktop } = instance;
          instance.config.dev = { ports: { hosting } };
          instance.request = (url, options) => { order.push(url); return request.call(instance, url, options); };
          instance.desktop = {
            ...desktop,
            ipc: { ...desktop.ipc, invoke: (channel, payload) => { order.push(channel); return desktop.ipc.invoke(channel, payload); } },
          };
          await instance._wireAuthBridge();
          return order;
        }, api.address().port);
        await waitFor(() => pings.length > before);
        return { timeline, pings: pings.slice(before) };
      });
    }, ({ timeline, pings }) => {
      assert.deepStrictEqual(timeline, [WAKEUP_ROUTE, 'desktop:auth:sync-request']);
      assert.deepStrictEqual(pings, [`${WAKEUP_ROUTE}?wakeup=true`]);
    });

    test('matching UIDs short-circuit in main\'s handler: no token round-trip, no local sign-in or sign-out', async () => {
      return withWindow(async ({ page, heard, main }) => {
        heard.syncs.length = 0;   // the window's own boot asked signed out
        main.currentUser = { uid: bridge.account.uid };
        await page(stageSession, { uid: bridge.account.uid });
        await page(() => window.__omegaInstance._wireAuthBridge());
        return { syncs: heard.syncs, local: await page(() => window.__local) };
      });
    }, ({ syncs, local }) => {
      // Main's catch ALSO answers needsSync:false, with an error field, so a null uid
      // falling through to the token fetch would differ only by that field.
      assert.deepStrictEqual(syncs, [{ contextUid: signedUp.uid, answer: { needsSync: false } }]);
      assert.deepStrictEqual(local, { signIns: 0, signOuts: 0 });
    });

    test('a click on the signin and account triggers opens the sign-in flow and the account page', async () => {
      return withWindow(async ({ page }) => {
        opened.length = 0;
        await page(click, 'omega-signin');
        await waitFor(() => opened.length === 1);
        await page(click, 'omega-account');
        await waitFor(() => opened.length === 2);
        omega.authFlow.cancel();
        return opened.map((url) => new URL(url)).map(({ origin, pathname }) => `${origin}${pathname}`);
      });
    }, (value) => assert.deepStrictEqual(value, ['https://localhost:4000/signin', 'https://localhost:4000/account']));

    // The client registers `omega-signout` (the one registration, at initialize); on
    // desktop it signs MAIN out, and the window's own sign-out is the broadcast
    // listener's, so one click signs the window out exactly once.
    test('a click on the client\'s signout trigger signs main out once, and the window through the broadcast alone', async () => {
      return withWindow(async ({ page, heard }) => {
        await page(stageSession, { uid: bridge.account.uid });
        await page(() => { window.confirm = () => true; });
        await page(click, 'omega-signout');
        const text = await waitFor(() => page(notice));
        await waitFor(() => page(() => window.__local.signOuts > 0));
        return { text, signOuts: heard.signOuts, local: await page(() => window.__local) };
      });
    }, ({ text, signOuts, local }) => {
      assert.strictEqual(text, 'Successfully signed out.');
      assert.strictEqual(signOuts, 1);
      assert.deepStrictEqual(local, { signIns: 0, signOuts: 1 });
    });

    test('the signout trigger shows the failure notice when main\'s Firebase sign-out rejects', async () => {
      return withWindow(async ({ page, main }) => {
        main.currentUser = { uid: bridge.account.uid };
        omega.auth._firebaseModule = { signOut: async () => { throw new Error('boom'); } };
        await page(() => { window.confirm = () => true; });
        await page(click, 'omega-signout');
        return waitFor(() => page(notice));
      });
    }, (value) => assert.strictEqual(value, 'Failed to sign out. Please try again.'));

    // Point the window's client at the suite's emulators, sign `account` in, or nobody,
    // then wire the bridge on that state: Firebase's own callback lands it, the client
    // reads the account document from Firestore, and the bridge pushes it. The window
    // then matches main's session, so its sync is due nothing. Answers once the push has landed.
    const landState = async (firebase, account) => {
      const instance = window.__omegaInstance;
      window.__plans = [];
      window.desktop.ipc.on('desktop:auth:plan-changed', (payload) => window.__plans.push(payload));
      instance.config.cloud = firebase.config.cloud;
      instance.config.dev = firebase.config.dev;
      const prior = instance.auth.state;
      await instance._initializeFirebase();
      if (account) await instance.auth.signInWithEmailAndPassword(account.email, account.password);
      await new Promise((resolve) => {
        instance.auth.listen((state) => {
          if (state !== prior && (account ? state.user.uid === account.uid : !state.user.authenticated)) resolve();
        });
      });
      await instance._wireAuthBridge();
      // A round trip on the same channel pair: whatever was pushed before it has landed.
      await instance.getMainUser();
      return instance.auth.user.toJSON();
    };

    // Sign `account` in on a window whose bridge is already wired, as the app does: the
    // bridge's listener hears it live. Answers once that state's push has landed.
    const signInLater = async (account) => {
      const instance = window.__omegaInstance;
      const landed = new Promise((resolve) => {
        instance.auth.listen((state) => { if (state.user.uid === account.uid) resolve(); });
      });
      await instance.auth.signInWithEmailAndPassword(account.email, account.password);
      await landed;
      await instance.getMainUser();
    };

    test('a window on the emulators with nobody signed in pushes nothing', async () => {
      return withWindow(async ({ page, heard }) => {
        await page(landState, bridge, null);
        return heard.pushes;
      });
    }, (value) => assert.deepStrictEqual(value, []));

    test('a sign-in that lands after the bridge is wired, both sides signed out, is pushed once', async () => {
      return withWindow(async ({ page, heard, main }) => {
        await page(landState, bridge, null);
        main.currentUser = { uid: bridge.account.uid };
        await page(signInLater, bridge.account);
        return heard.pushes.map(({ uid }) => uid);
      });
    }, (value) => assert.deepStrictEqual(value, [signedUp.uid]));

    test('a window signed in on the emulators pushes { uid, document, identity }, the document read from Firestore', async () => {
      return withWindow(async ({ page, heard, main }) => {
        main.currentUser = { uid: bridge.account.uid };
        const rendererUser = await page(landState, bridge, bridge.account);
        return { pushes: heard.pushes, rendererUser };
      });
    }, ({ pushes, rendererUser }) => {
      assert.deepStrictEqual(rendererUser.subscription.product.id, 'premium', 'the window built its user from the seeded document');
      assert.deepStrictEqual(rendererUser.subscription.status, 'active', 'the window built its user from the seeded document');
      assert.deepStrictEqual(pushes, [{
        uid: signedUp.uid,
        document: rendererUser,
        identity: { uid: signedUp.uid, email: signedUp.email, ...PROFILE, emailVerified: true },
      }]);
    });

    test('main\'s auth.user is built from that push, and the window hears one plan-changed broadcast of it', async () => {
      return withWindow(async ({ page, main }) => {
        main.currentUser = { uid: bridge.account.uid };
        const { authenticated, plan } = omega.auth.user;
        const rendererUser = await page(landState, bridge, bridge.account);
        const { user } = omega.auth;
        return {
          before: { authenticated, plan },
          rendererUser,
          main: { uid: user.uid, plan: user.plan, active: user.active, displayName: user.profile.displayName, document: user.toJSON() },
          broadcasts: await waitFor(() => page(() => (window.__plans.length > 0 ? window.__plans : null))),
        };
      });
    }, ({ before: signedOut, rendererUser, main, broadcasts }) => {
      assert.deepStrictEqual(signedOut, { authenticated: false, plan: 'basic' });
      assert.deepStrictEqual(main, { uid: signedUp.uid, plan: 'premium', active: true, displayName: PROFILE.displayName, document: rendererUser });
      assert.deepStrictEqual(broadcasts, [{ document: rendererUser }]);
    });
  });
});
