// The renderer's auth bridge (`_wireAuthBridge`) end to end: the built main view in a
// real window, its real preload, and main's real lib/auth.js handlers over real IPC.
// Both sides only ever READ a Firebase session here, so `currentUser` and the account
// document are staged: a real one needs the auth emulator, which the e2e desktop lane
// drives. `shell.openExternal` (the developer's browser) and the page's `confirm` (a
// person at a dialog) are the other two stand-ins.

const assert = require('node:assert/strict');
const { describe, inApp, fixtureOnly } = require('@omega.js/desktop/test');
const { WAKEUP_ROUTE } = require('@omega.js/client/modules/request.js');

// The fixture's main view hands its instance to the window, which a real target's does not.
describe('renderer auth bridge: the window, the preload and main\'s own handlers', { skip: fixtureOnly() }, () => {
  inApp('boot', ({ test, before, after, waitFor, omega, require }) => {
    const UID = 'uid-abc';
    const IDENTITY = { uid: UID, email: 'a@b.co', displayName: 'Abc', photoURL: 'https://example.com/a.png', emailVerified: true };
    const DOCUMENT = { subscription: { product: { id: 'premium' }, status: 'active' } };

    const opened = [];   // every URL main handed the system browser
    const pings = [];    // every request the window sent the local API
    let api = null;
    let windows = 0;

    before(async () => {
      require('electron').shell.openExternal = async (url) => { opened.push(url); };
      api = require('http').createServer((request, response) => {
        pings.push(request.url);
        response.end('{}');
      });
      await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
      omega.config.dev = { ports: { website: 4000 } };
      // The app's own main window asks main too: let it finish before any case counts.
      const main = await waitFor(() => omega.windows.get('main'));
      await waitFor(() => !main.webContents.isLoading() && main.webContents.executeJavaScript('Boolean(window.__omegaInstance?.shell)'));
    });
    after(() => new Promise((resolve) => {
      api.closeAllConnections();
      api.close(resolve);
    }));

    /**
     * Run `fn` with a fresh window on the main view and what main's auth handlers were
     * asked and answered, main's session staged as `mainUser`. `page(code, ...args)`
     * runs a function in the window.
     */
    async function withWindow(mainUser, fn) {
      const { auth } = omega;
      const saved = { ...auth };
      const heard = { syncs: [], pushes: [], signOuts: 0 };
      auth._firebaseAuth = mainUser && { currentUser: mainUser };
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
        return await fn({ page, heard });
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
      return withWindow(null, async ({ heard }) => heard.syncs.map(({ contextUid }) => contextUid));
    }, (value) => assert.deepStrictEqual(value, [null]));

    // Main answers a sync-request that needs a token by POSTing /omega/user/token, the
    // app's first backend call, on a function that is cold at every launch. The ping goes
    // out before the bridge waits on anything, so the cold start burns down while auth settles.
    test('the bridge warms the backend first, then syncs', async () => {
      return withWindow(null, async ({ page }) => {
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
      return withWindow({ uid: UID }, async ({ page, heard }) => {
        heard.syncs.length = 0;   // the window's own boot asked signed out
        await page(stageSession, { uid: UID });
        await page(() => window.__omegaInstance._wireAuthBridge());
        return { syncs: heard.syncs, local: await page(() => window.__local) };
      });
    }, ({ syncs, local }) => {
      // Main's catch ALSO answers needsSync:false, with an error field, so a null uid
      // falling through to the token fetch would differ only by that field.
      assert.deepStrictEqual(syncs, [{ contextUid: 'uid-abc', answer: { needsSync: false } }]);
      assert.deepStrictEqual(local, { signIns: 0, signOuts: 0 });
    });

    test('a click on the signin and account triggers opens the sign-in flow and the account page', async () => {
      return withWindow(null, async ({ page }) => {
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
      return withWindow(null, async ({ page, heard }) => {
        await page(stageSession, { uid: UID });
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
      return withWindow({ uid: UID }, async ({ page }) => {
        omega.auth._firebaseModule = { signOut: async () => { throw new Error('boom'); } };
        await page(() => { window.confirm = () => true; });
        await page(click, 'omega-signout');
        return waitFor(() => page(notice));
      });
    }, (value) => assert.strictEqual(value, 'Failed to sign out. Please try again.'));

    // Wire the bridge on an instance whose Firebase can boot, so the client's own
    // listeners hear each state, then land `user` the way Firebase's callback does.
    const landState = async (user, accountDocument) => {
      const instance = window.__omegaInstance;
      window.__plans = [];
      window.desktop.ipc.on('desktop:auth:plan-changed', (payload) => window.__plans.push(payload));
      instance.config.cloud = { config: { apiKey: 'staged' } };
      instance._firebaseApp = {};
      instance.auth._getAccountData = async () => accountDocument;
      await instance._wireAuthBridge();
      await instance.auth._handleAuthStateChange(user);
      // A round trip on the same channel pair: whatever was pushed before it has landed.
      await instance.getMainUser();
      return instance.auth.user.toJSON();
    };

    test('a signed-out state pushes nothing', async () => {
      return withWindow({ uid: UID }, async ({ page, heard }) => {
        await page(landState, null, {});
        return heard.pushes;
      });
    }, (value) => assert.deepStrictEqual(value, []));

    test('a signed-in state pushes { uid, document, identity }, and main\'s auth.user is built from it', async () => {
      return withWindow({ uid: UID }, async ({ page, heard }) => {
        const { authenticated, plan } = omega.auth.user;
        const rendererUser = await page(landState, IDENTITY, DOCUMENT);
        const { user } = omega.auth;
        return {
          before: { authenticated, plan },
          pushes: heard.pushes,
          rendererUser,
          main: { uid: user.uid, plan: user.plan, active: user.active, displayName: user.profile.displayName, document: user.toJSON() },
          broadcasts: await waitFor(() => page(() => (window.__plans.length > 0 ? window.__plans : null))),
          identity: IDENTITY,
        };
      });
    }, ({ before: signedOut, pushes, rendererUser, main, broadcasts, identity }) => {
      assert.deepStrictEqual(signedOut, { authenticated: false, plan: 'basic' });
      assert.deepStrictEqual(pushes, [{ uid: 'uid-abc', document: rendererUser, identity }]);
      assert.deepStrictEqual(main, { uid: 'uid-abc', plan: 'premium', active: true, displayName: 'Abc', document: rendererUser });
      assert.deepStrictEqual(broadcasts, [{ document: rendererUser }]);
    });
  });
});
