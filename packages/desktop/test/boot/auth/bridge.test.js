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
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { WAKEUP_ROUTE } = require('@omega.js/client/modules/request.js');

// A signed-in person reads their own record, but for one the brand refuses
const RULES = "rules_version = '2'; service cloud.firestore { match /databases/{db}/documents { match /users/{uid} { allow read: if request.auth.uid == uid && !exists(/databases/$(db)/documents/refusals/$(uid)); } } }";
// An hour from now: seen after any sign-in of the suite, so the window has nothing to send for the account
const SEEN = Date.now() + 60 * 60 * 1000;
const DOCUMENT = {
  subscription: { product: { id: 'premium' }, status: 'active' },
  flags: { signupProcessed: true },
  consent: { legal: { status: 'granted' } },
  metadata: { updated: { timestamp: new Date(SEEN).toISOString(), timestampUNIX: Math.floor(SEEN / 1000) } },
};
// A person whose sign-up no browser has finished
const UNFINISHED = { flags: { signupProcessed: false }, consent: { legal: { status: 'revoked' } } };
const PROFILE = { displayName: 'Abc', photoURL: 'https://example.com/a.png' };

// The fixture's main view hands its instance to the window, which a real target's does not.
describe('renderer auth bridge: the window, the preload and main\'s own handlers', { skip: fixtureOnly() || needs('firebase', 'java') }, () => {
  let firebase = null;
  // Node's copy, which the checks read; the app reads the same account from OMEGA_TEST_AUTH_BRIDGE.
  let signedUp = null;
  let unfinished = null;

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-desktop-auth-bridge', prefix: 'omega-desktop-auth-bridge-', rules: RULES });
    signedUp = await firebase.account({ doc: DOCUMENT, displayName: PROFILE.displayName, photoUrl: PROFILE.photoURL });
    unfinished = await firebase.account({ doc: UNFINISHED });
    // Three whose record a case changes, one the rules refuse, and one whose account a case ends
    const people = {};
    for (const name of ['followed', 'counted', 'unread', 'refused', 'ended']) people[name] = await firebase.account({ doc: DOCUMENT });
    await firebase.seed(`refusals/${people.refused.uid}`, { refused: true });
    applyEnv({ OMEGA_TEST_AUTH_BRIDGE: JSON.stringify({ config: firebase.config, document: DOCUMENT, account: signedUp, unfinished, ...people }) });
  });
  after(() => firebase?.stop());

  inApp('boot', ({ test, before, after, waitFor, omega, frameworkDistRoot, require }) => {
    let trips = null;    // devkit's sign-in trips: the website's answer, and the line of a wait
    const opened = [];   // every URL main handed the system browser
    const pings = [];    // every request the window sent the local API
    const posts = [];    // each of those that was no GET, `{ method, url, bearer, body }`
    let api = null;
    let windows = 0;
    let bridge = null;   // the suite's emulators and account, as Node's before handed them on

    // A module of devkit's, by its path there
    const devkit = (...at) => require(require('path').join(frameworkDistRoot, 'vendor', 'devkit', ...at));
    let stagedSession = null;   // devkit's, a Firebase session as a case stages one

    before(async () => {
      bridge = JSON.parse(process.env.OMEGA_TEST_AUTH_BRIDGE);
      trips = devkit('test', 'sign-in-trips.js');
      ({ stagedSession } = devkit('test', 'staged-session.js'));
      require('electron').shell.openExternal = async (url) => { opened.push(url); };
      api = require('http').createServer((request, response) => {
        const { method, url, headers } = request;
        // The backend's own answer to a page on another origin, its preflight included
        response.writeHead(200, {
          'access-control-allow-origin': headers.origin || '*',
          'access-control-allow-headers': headers['access-control-request-headers'] || '*',
          'access-control-allow-credentials': 'true',
          'content-type': 'application/json',
        });
        if (method === 'OPTIONS') { return response.end(); }
        pings.push(url);
        let body = '';
        request.on('data', (chunk) => { body += chunk; });
        request.on('end', () => {
          if (method !== 'GET') posts.push({ method, url, bearer: headers.authorization, body });
          response.end(JSON.stringify({ agreed: true }));
        });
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
     * `page(code, ...args)` runs a function in the window, `another()` opens one more and
     * answers its `page`, once main has answered its first sync unless told otherwise. No
     * sign-in waits as the case starts.
     */
    async function withWindow(fn) {
      const { auth } = omega;
      const saved = { ...auth };
      const heard = { syncs: [], pushes: [], signOuts: 0 };
      const main = stagedSession(null);
      const wins = [];
      omega.storage.delete('signIn');
      auth._firebaseAuth = main;
      auth._handleSyncRequest = async (contextUid, event) => {
        const answer = await saved._handleSyncRequest(contextUid, event);
        heard.syncs.push({ contextUid, answer });
        return answer;
      };
      // Each is handed the event too, by which main knows the page that asks
      auth._handleAccountResolved = (payload, ...event) => {
        heard.pushes.push(payload);
        return saved._handleAccountResolved(payload, ...event);
      };
      auth.signOut = () => {
        heard.signOuts += 1;
        return saved.signOut();
      };

      const another = async ({ isSynced = true } = {}) => {
        const asked = heard.syncs.length;
        windows += 1;
        const win = await omega.windows.create(`auth-bridge-${windows}`, { view: 'main', show: false, persistBounds: false });
        wins.push(win);
        const page = (code, ...args) => win.webContents.executeJavaScript(`(${code})(...${JSON.stringify(args)})`, true);
        // The view's entry initializes its own instance, which draws the page and asks main beside it.
        await waitFor(() => page(() => Boolean(window.__omegaInstance?.shell)));
        if (isSynced) await waitFor(() => heard.syncs.length > asked);
        await win.webContents.executeJavaScript(`window.__stagedSession = ${stagedSession}; true`);
        return page;
      };
      try {
        return await fn({ page: await another(), another, heard, main });
      } finally {
        wins.forEach((win) => win.destroy());
        Object.assign(auth, saved);
        omega.storage.delete('signIn');
      }
    }

    // Stage the window's own Firebase session, `options` devkit's stagedSession's, and count how
    // often that session begins and ends.
    const stageSession = (user, options) => {
      const instance = window.__omegaInstance;
      window.__local = { signIns: 0, signOuts: 0 };
      instance._firebaseAuth = window.__stagedSession(user, options);
      instance.auth.signInWithCustomToken = async () => { window.__local.signIns += 1; };
      instance.auth._signOutSession = async () => { window.__local.signOuts += 1; };
    };

    // A round trip to main: what the window told main, or main the window, before it has landed.
    const roundTrip = () => window.desktop.storage.get('round-trip').then(() => null);

    const isOut = () => !window.__omegaInstance.auth.user.authenticated;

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
      const asked = syncs.map(({ contextUid, answer: { signInWaiting, ...answer } }) => ({ contextUid, answer }));
      assert.deepStrictEqual(asked, [{ contextUid: signedUp.uid, answer: { needsSync: false } }]);
      assert.deepStrictEqual(local, { signIns: 0, signOuts: 0 });
    });

    // Firebase restores a saved session a moment after a start, on each side by itself. These hold
    // that back on one side: what the window told main, main's answers, and what the window then did.
    const wire = () => window.__omegaInstance._wireAuthBridge().then(() => null);
    const outcome = async (page, heard) => ({
      syncs: heard.syncs.map(({ contextUid, answer: { signInWaiting, ...answer } }) => ({ contextUid, answer })),
      local: await page(() => window.__local),
    });

    // The window comes back to the account while main has `session`; it wires its bridge first.
    const comesBack = (session) => withWindow(async ({ page, heard }) => {
      omega.auth._firebaseAuth = session;
      heard.syncs.length = 0;
      await page(stageSession, { uid: bridge.account.uid }, { restoring: true });
      const wired = page(wire);
      // What the window asked before its session was back has reached main
      await page(roundTrip);
      await page(() => { window.__omegaInstance._firebaseAuth.restored(); });
      await wired;
      return outcome(page, heard);
    });

    test('a window whose saved session comes back while main is signed out is signed out too', async () => {
      return comesBack(stagedSession(null));
    }, (value) => assert.deepStrictEqual(value, {
      syncs: [{ contextUid: signedUp.uid, answer: { needsSync: true, signOut: true } }], local: { signIns: 0, signOuts: 1 },
    }));

    test('a window whose saved session comes back to main\'s own person is in sync, and no token is fetched for it', async () => {
      return comesBack(stagedSession({ uid: bridge.account.uid }));
    }, (value) => assert.deepStrictEqual(value, {
      syncs: [{ contextUid: signedUp.uid, answer: { needsSync: false } }], local: { signIns: 0, signOuts: 0 },
    }));

    test('a signed-in window that asks while main still restores the same person stays signed in, and no token is fetched for it', async () => {
      return withWindow(async ({ page, heard }) => {
        const session = stagedSession({ uid: bridge.account.uid }, { restoring: true });
        const { authStateReady } = session;
        const asked = new Promise((resolve) => {
          session.authStateReady = () => {
            resolve();
            return authStateReady();
          };
        });
        omega.auth._firebaseAuth = session;
        heard.syncs.length = 0;
        await page(stageSession, { uid: bridge.account.uid });

        const wired = page(wire);
        // Main waits for its session, or has answered without it
        await Promise.race([asked, wired]);
        session.restored();
        await wired;
        return outcome(page, heard);
      });
    }, (value) => assert.deepStrictEqual(value, {
      syncs: [{ contextUid: signedUp.uid, answer: { needsSync: false } }], local: { signIns: 0, signOuts: 0 },
    }));

    // Google can take its time over a saved session, and nobody looks at a window that waits for it
    test('a window that opens while main still restores its session runs its own code, its theme button included, and is in sync after', async () => {
      return withWindow(async ({ another, heard }) => {
        const session = stagedSession(null, { restoring: true });
        const appearance = omega.theme.get();
        omega.auth._firebaseAuth = session;
        heard.syncs.length = 0;
        try {
          const page = await another({ isSynced: false });
          await page(() => window.__omegaInstance.ready.then(() => null));
          await page(() => {
            const button = document.createElement('button');
            button.dataset.omegaThemeSet = 'dark';
            document.body.appendChild(button);
            button.click();
          });
          await waitFor(() => omega.theme.get() === 'dark');
          const early = heard.syncs.length;

          session.restored();
          await waitFor(() => heard.syncs.length > 0);
          return { early, syncs: heard.syncs.map(({ contextUid }) => contextUid) };
        } finally {
          omega.theme.set(appearance);
        }
      });
    }, (value) => assert.deepStrictEqual(value, { early: 0, syncs: [null] }));

    test('a click on the signin and account triggers opens the sign-in and the account page', async () => {
      return withWindow(async ({ page }) => {
        opened.length = 0;
        await page(click, 'omega-signin');
        await waitFor(() => opened.length === 1);
        await page(click, 'omega-account');
        await waitFor(() => opened.length === 2);
        return opened.map((url) => new URL(url)).map(({ origin, pathname }) => `${origin}${pathname}`);
      });
    }, (value) => assert.deepStrictEqual(value, ['https://localhost:4000/signin', 'https://localhost:4000/account']));

    test('omega.auth.signIn() in a window has main open the website once, and answers that address', async () => {
      return withWindow(async ({ page }) => {
        opened.length = 0;
        const address = await page(() => window.__omegaInstance.auth.signIn());
        return { address, opened: opened.slice() };
      });
    }, ({ address, opened: seen }) => {
      assert.deepStrictEqual(seen, [address]);
      assert.strictEqual(new URL(address).pathname, '/signin');
    });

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

    // Sign `account` in on a window that is on the suite's emulators: Firebase's own callback
    // lands it, the client reads the account document from Firestore, and the bridge the window
    // wired as it started pushes it. Answers once that push has landed.
    const signInLater = async (account) => {
      const { auth } = window.__omegaInstance;
      // On a slow machine a sign-in lands without its document first, `stale`, and no window tells main of
      // that, nor of the account another window has left saved
      const landed = new Promise((resolve) => {
        auth.listen({ saved: false }, ({ user, stale }) => { if (user.uid === account.uid && !stale) resolve(); });
      });
      await auth.signInWithEmailAndPassword(account.email, account.password);
      await landed;
      await window.desktop.storage.get('round-trip');
      return auth.user.toJSON();
    };

    // Point the window's client at the suite's emulators, with nobody signed in there.
    const onEmulators = async (firebase) => {
      const instance = window.__omegaInstance;
      window.__plans = [];
      window.desktop.ipc.on('desktop:auth:plan-changed', (payload) => window.__plans.push(payload));
      instance.config.cloud = firebase.config.cloud;
      instance.config.dev = firebase.config.dev;
      await instance._initializeFirebase();
      await instance.auth.sessionUser();
    };

    // The two at once: the window's own account, once main has heard of it.
    const signedInOn = async (page, account, firebase = bridge) => {
      await page(onEmulators, firebase);
      return page(signInLater, account);
    };

    test('a window on the emulators with nobody signed in pushes nothing', async () => {
      return withWindow(async ({ page, heard }) => {
        await page(onEmulators, bridge);
        await page(roundTrip);
        return heard.pushes;
      });
    }, (value) => assert.deepStrictEqual(value, []));

    test('a sign-in that lands after the bridge is wired, both sides signed out, is pushed once', async () => {
      return withWindow(async ({ page, heard, main }) => {
        main.currentUser = { uid: bridge.account.uid };
        await signedInOn(page, bridge.account);
        return heard.pushes.map(({ uid }) => uid);
      });
    }, (value) => assert.deepStrictEqual(value, [signedUp.uid]));

    test('a window signed in on the emulators pushes { uid, document, identity }, the document read from Firestore', async () => {
      return withWindow(async ({ page, heard, main }) => {
        main.currentUser = { uid: bridge.account.uid };
        const rendererUser = await signedInOn(page, bridge.account);
        return { pushes: heard.pushes.map(({ uid, document, identity }) => ({ uid, document, identity })), rendererUser };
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

    test('a window sends the one request of its signed-in person by the website\'s rule: at once for one nobody finished, none for one just seen', async () => {
      return withWindow(async ({ page, main }) => {
        const dev = { ports: { ...bridge.config.dev.ports, hosting: api.address().port } };
        const own = { ...bridge, config: { ...bridge.config, dev } };
        main.currentUser = { uid: bridge.account.uid };
        posts.length = 0;
        await signedInOn(page, bridge.account, own);
        const forSeen = posts.length;
        main.currentUser = { uid: bridge.unfinished.uid };
        await page(signInLater, bridge.unfinished);
        await waitFor(() => posts.length > forSeen);
        return { forSeen, posts };
      });
    }, ({ forSeen, posts }) => {
      assert.strictEqual(forSeen, 0);
      assert.deepStrictEqual(posts.map(({ method, url }) => [method, url]), [['POST', '/omega/user/activity']]);
      const [{ bearer, body }] = posts;
      assert.strictEqual(JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url')).user_id, unfinished.uid, 'as that person');
      assert.ok(JSON.parse(body).context, 'with where they are');
    });

    test('main\'s auth.user is built from that push, and the window hears one plan-changed broadcast of it', async () => {
      return withWindow(async ({ page, main }) => {
        main.currentUser = { uid: bridge.account.uid };
        const { authenticated, plan } = omega.auth.user;
        const rendererUser = await signedInOn(page, bridge.account);
        const user = await omega.auth.getUser();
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

    test('a window whose read the rules refuse tells main so: main has the sign-in alone, and `denied`', async () => {
      return withWindow(async ({ page, main }) => {
        main.currentUser = { uid: bridge.refused.uid };
        await signedInOn(page, bridge.refused);
        const { user, denied, stale } = omega.auth.state;
        return { uid: user.uid, plan: user.plan, denied, stale, refused: bridge.refused.uid };
      });
    }, ({ refused, ...value }) => assert.deepStrictEqual(value, { uid: refused, plan: 'basic', denied: true, stale: false }));

    // Google's answers to main are staged: any token signs one person in.
    const stageFirebase = () => {
      omega.auth._firebaseModule = {
        async signInWithCustomToken(session) {
          session.currentUser = { uid: 'uid-1', email: 'one@brand.test', displayName: null, photoURL: null, emailVerified: true, providerData: [] };
          return { user: session.currentUser };
        },
        async signOut(session) { session.currentUser = null; },
      };
    };

    // How often a window shows the line that a sign-in waits; another notice may stand beside it.
    const lines = (page) => page((line) => Array.from(document.querySelectorAll('.alert')).filter(({ textContent }) => textContent.trim() === line).length, trips.WAITING_LINE);

    // Whoever holds a token of the session is signed in with it, and every page in a window with
    // the preload can ask main for one, and hear it when main signs in.
    test('main hands a token to a page of the app and to one of the website, and none to a page of another site', async () => {
      return withWindow(async ({ page, main }) => {
        const win = omega.windows.get(`auth-bridge-${windows}`);
        const { dev } = omega.config;
        const server = `http://127.0.0.1:${api.address().port}`;
        const ask = () => page(async () => (await window.desktop.ipc.invoke('desktop:auth:sync-request', { contextUid: null })).customToken ?? null);
        const hear = () => page(() => {
          window.__heard = [];
          window.desktop.ipc.on('desktop:auth:sign-in-with-token', ({ token }) => window.__heard.push(token));
        });
        // Main answers a page of any site this one, so what it told the page before has landed
        const heard = async () => {
          await ask();
          return page(() => window.__heard);
        };
        omega.auth._fetchCustomToken = async () => 'a-fresh-token';
        stageFirebase();
        const signedIn = { uid: bridge.account.uid, email: 'a@brand.test', providerData: [] };

        const seen = {};
        const visit = async (where) => {
          main.currentUser = signedIn;
          seen[where] = { asked: await ask() };
          // A window on the website is sent through its /signin instead
          if (where === 'website') return;
          await hear();
          await omega.auth.signInWithCustomToken('token-1');
          seen[where].heard = await heard();
        };

        try {
          await visit('app');
          omega.config.dev = { ...dev, origin: server };
          await win.loadURL(`${server}/pricing`);
          await visit('website');
          omega.config.dev = { ...dev, origin: 'https://website.invalid' };
          await win.loadURL(`${server}/pricing`);
          await visit('another site');
          return seen;
        } finally {
          omega.config.dev = dev;
        }
      });
    }, (seen) => assert.deepStrictEqual(seen, {
      app: { asked: 'a-fresh-token', heard: ['token-1'] },
      website: { asked: 'a-fresh-token' },
      'another site': { asked: null, heard: [] },
    }));

    test('a sign-out main tells of while a window waits for its answer is not lost: the token that comes after it brings nobody back', async () => {
      return withWindow(async ({ page, main }) => {
        stageFirebase();
        const signIns = () => page(() => window.__local.signIns);
        const person = { uid: bridge.account.uid, email: bridge.account.email, providerData: [] };
        // The premise: a window that is signed out is signed in by main's answer
        omega.auth._fetchCustomToken = async () => 'a-token';
        main.currentUser = person;
        await page(stageSession, null);
        await page(wire);
        const answered = await signIns();

        const token = Promise.withResolvers();
        const asked = new Promise((resolve) => {
          omega.auth._fetchCustomToken = () => {
            resolve();
            return token.promise;
          };
        });
        await page(stageSession, null);
        const wired = page(wire);
        await asked;
        await omega.auth.signOut();
        // What main told the window of it has landed
        await page(roundTrip);
        token.resolve('a-late-token');
        await wired;
        return { answered, late: await signIns() };
      });
    }, (value) => assert.deepStrictEqual(value, { answered: 1, late: 0 }));

    test('main takes the account a page of the app tells of, and one of the website; the one a page of another site tells of is dropped', async () => {
      return withWindow(async ({ page, main }) => {
        const win = omega.windows.get(`auth-bridge-${windows}`);
        const { dev } = omega.config;
        const server = `http://127.0.0.1:${api.address().port}`;
        const { uid, email } = bridge.account;
        const tell = (id) => page((payload) => window.desktop.ipc.invoke('desktop:auth:account-resolved', payload).then(() => null), {
          uid, identity: { uid, email }, document: { subscription: { product: { id }, status: 'active' } },
        });
        const visit = async (where) => {
          await tell(`told-by-${where}`);
          const { user } = omega.auth;
          return { uid: user.uid, plan: user.plan };
        };

        main.currentUser = { uid, email };
        try {
          const app = await visit('app');
          omega.config.dev = { ...dev, origin: server };
          await win.loadURL(`${server}/pricing`);
          const website = await visit('website');
          omega.config.dev = { ...dev, origin: 'https://website.invalid' };
          await win.loadURL(`${server}/pricing`);
          return { app, website, elsewhere: await visit('elsewhere') };
        } finally {
          omega.config.dev = dev;
        }
      });
    }, (seen) => {
      const known = (plan) => ({ uid: signedUp.uid, plan });
      assert.deepStrictEqual(seen, { app: known('told-by-app'), website: known('told-by-website'), elsewhere: known('told-by-website') });
    });

    // The address a sign-in answers holds the one-time value that makes the app take its answer.
    test('a page of the app and one of the website start a sign-in and sign out; a page of another site is refused both, and no address opens for it', async () => {
      return withWindow(async ({ page, heard }) => {
        const win = omega.windows.get(`auth-bridge-${windows}`);
        const { dev } = omega.config;
        const server = `http://127.0.0.1:${api.address().port}`;
        const ask = (channel) => page((asked) => window.desktop.ipc.invoke(asked).then(
          (value) => ({ value: value ?? 'nothing' }), (error) => ({ isRefused: error.message.includes('refused') }),
        ), channel);
        // Nobody is signed in, so a sign-out moves no window that shows the website
        stageFirebase();

        const visit = async () => {
          opened.length = 0;
          const signOuts = heard.signOuts;
          const signIn = await ask('desktop:auth:sign-in');
          const signOut = await ask('desktop:auth:sign-out');
          const isTold = opened.length > 0 && signIn.value === opened[0];
          return { opened: opened.length, isTold, isRefused: signIn.isRefused ?? false, signOut, signOuts: heard.signOuts - signOuts };
        };

        try {
          const app = await visit();
          omega.config.dev = { ...dev, origin: server };
          await win.loadURL(`${server}/pricing`);
          const website = await visit();
          omega.config.dev = { ...dev, origin: 'https://website.invalid' };
          await win.loadURL(`${server}/pricing`);
          return { app, website, elsewhere: await visit() };
        } finally {
          omega.config.dev = dev;
        }
      });
    }, (seen) => {
      const answered = { opened: 1, isTold: true, isRefused: false, signOut: { value: 'nothing' }, signOuts: 1 };
      assert.deepStrictEqual(seen, {
        app: answered,
        website: answered,
        elsewhere: { opened: 0, isTold: false, isRefused: true, signOut: { isRefused: true }, signOuts: 0 },
      });
    });

    test('a person who signs out and leaves the next sign-in halfway is told so, and "Sign in" works again', async () => {
      return withWindow(async ({ page, main }) => {
        stageFirebase();
        main.currentUser = { uid: bridge.account.uid };
        await signedInOn(page, bridge.account);
        const signedIn = await lines(page);

        await page(() => { window.confirm = () => true; });
        await page(click, 'omega-signout');
        await waitFor(() => page(isOut));
        opened.length = 0;
        await page(click, 'omega-signin');
        const halfway = { lines: await waitFor(() => lines(page)), session: main.currentUser };

        await page(click, 'omega-signin');
        await waitFor(() => opened.length === 2);
        const accepted = await omega.auth.finishSignIn(trips.answerOf(opened[1], { token: 'token-1' }));
        await waitFor(async () => (await lines(page)) === 0);
        return { signedIn, halfway, accepted };
      });
    }, (value) => assert.deepStrictEqual(value, { signedIn: 0, halfway: { lines: 1, session: null }, accepted: true }));

    test('a window that opens while a sign-in waits shows the line too, and the answer takes it off every window', async () => {
      return withWindow(async ({ page, another }) => {
        stageFirebase();
        await omega.auth.signIn();
        const first = await waitFor(() => lines(page));
        const later = await another();
        const second = await waitFor(() => lines(later));

        await omega.auth.finishSignIn(trips.answerOf(opened.at(-1), { token: 'token-1' }));
        await waitFor(async () => (await lines(page)) + (await lines(later)) === 0);
        return { first, second };
      });
    }, (value) => assert.deepStrictEqual(value, { first: 1, second: 1 }));

    test('a window that opens once the hour of a sign-in is over shows no line', async () => {
      return withWindow(async ({ another, heard }) => {
        const { now } = Date;
        Date.now = () => now() - 61 * 60 * 1000;
        try { await omega.auth.signIn(); } finally { Date.now = now; }

        const asked = heard.syncs.length;
        const later = await another();
        return { asked: heard.syncs.length - asked, lines: await lines(later) };
      });
    }, (value) => assert.deepStrictEqual(value, { asked: 1, lines: 0 }));

    test('a signed-in person who starts a sign-in sees no line', async () => {
      return withWindow(async ({ page, main }) => {
        main.currentUser = { uid: bridge.account.uid };
        await signedInOn(page, bridge.account);

        await omega.auth.signIn();
        // What main told the window of it has landed
        await page(roundTrip);
        return lines(page);
      });
    }, (value) => assert.strictEqual(value, 0));

    // One call to an emulator of the suite's, as the project's owner.
    async function asOwner(method, port, at, body) {
      const answer = await fetch(`http://127.0.0.1:${port}/${at}`, {
        method,
        headers: { authorization: 'Bearer owner', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!answer.ok) throw new Error(`the emulator answered ${answer.status}: ${await answer.text()}`);
    }

    // Change what the person's record holds, as the backend does: a real write to the suite's emulator.
    function write({ uid }, changes) {
      const { encodeFields } = devkit('firestore-values.js');
      const { cloud, dev } = bridge.config;
      return asOwner('PATCH', dev.ports.firestore, `v1/projects/${cloud.config.projectId}/databases/(default)/documents/users/${uid}`, {
        fields: encodeFields({ ...bridge.document, ...changes }),
      });
    }

    // Wait until a window's own account passes `check`, and what the window told main of it has landed
    async function reaches(page, check) {
      await waitFor(() => page(check));
      await page(roundTrip);
    }

    // ─── Who a sign-out ends ───
    test('omega.auth.signOut() in one of two windows signs main and both windows out, and answers nothing', async () => {
      return withWindow(async ({ page, another, heard, main }) => {
        stageFirebase();
        const pages = [page, await another()];
        main.currentUser = { uid: bridge.account.uid };
        for (const each of pages) await signedInOn(each, bridge.account);

        const answer = await page(() => window.__omegaInstance.auth.signOut().then((value) => value ?? 'nothing'));
        const session = main.currentUser;
        for (const each of pages) await reaches(each, isOut);
        return { answer, session, signOuts: heard.signOuts };
      });
    }, (value) => assert.deepStrictEqual(value, { answer: 'nothing', session: null, signOuts: 1 }));

    test('a window ends its own session on main\'s word, and main hears of no second sign-out', async () => {
      return withWindow(async ({ page, heard, main }) => {
        stageFirebase();
        main.currentUser = { uid: bridge.account.uid };
        await signedInOn(page, bridge.account);

        await omega.auth.signOut();
        await reaches(page, isOut);
        return heard.signOuts;
      });
    }, (value) => assert.strictEqual(value, 1));

    test('a window signed in and out on main\'s word says who by the id, and no line of its own or of runtime.log holds the address', async () => {
      return withWindow(async ({ page, main }) => {
        const { uid, email } = bridge.account;
        const file = require('path').join(process.cwd(), 'logs', 'runtime.log');
        const logged = () => require('fs').readFileSync(file, 'utf8');
        const before = logged().length;
        const own = [];
        omega.windows.get(`auth-bridge-${windows}`).webContents.on('console-message', ({ message }) => { own.push(message); });

        stageFirebase();
        main.currentUser = { uid, email, providerData: [] };
        // What the Auth emulator takes for a custom token
        omega.auth._fetchCustomToken = async () => JSON.stringify({ uid });
        await page(onEmulators, bridge);
        await page(wire);
        await reaches(page, () => window.__omegaInstance.auth.user.authenticated);
        await omega.auth.signOut();
        await reaches(page, isOut);
        await page(roundTrip);
        return { own, logged: logged().slice(before).split('\n') };
      });
    }, ({ own, logged }) => {
      assert.ok(own.some((line) => line.includes(signedUp.uid)), `the window says who: ${own.join('\n')}`);
      assert.ok(logged.some((line) => line.includes(`Signed in: uid=${signedUp.uid}`)), `and so does main: ${logged.join('\n')}`);
      assert.deepStrictEqual([...own, ...logged].filter((line) => line.includes(signedUp.email)), []);
    });

    test('a window whose session Firebase says is over signs out by itself, and main stays signed in', async () => {
      return withWindow(async ({ page, heard, main }) => {
        const { uid } = bridge.ended;
        main.currentUser = { uid };
        await signedInOn(page, bridge.ended);
        const { cloud, dev } = bridge.config;
        await asOwner('POST', dev.ports.auth, `identitytoolkit.googleapis.com/v1/projects/${cloud.config.projectId}/accounts:update`, { localId: uid, disableUser: true });

        const answer = await page(() => window.__omegaInstance.auth.probeSession());
        await reaches(page, isOut);
        return { answer, isMainIn: main.currentUser?.uid === uid, signOuts: heard.signOuts };
      });
    }, (value) => assert.deepStrictEqual(value, { answer: 'gone', isMainIn: true, signOuts: 0 }));

    test('a change of the record that two windows follow reaches main, and main\'s listeners hear it once', async () => {
      return withWindow(async ({ page, another, main }) => {
        const pages = [page, await another()];
        main.currentUser = { uid: bridge.followed.uid };
        for (const each of pages) await signedInOn(each, bridge.followed);

        const plans = [];
        const off = omega.auth.listen(({ user }) => plans.push(user.plan));
        try {
          await waitFor(() => plans.length > 0);
          await write(bridge.followed, { subscription: { product: { id: 'max' }, status: 'active' } });
          for (const each of pages) await reaches(each, () => window.__omegaInstance.auth.user.plan === 'max');
          return { plan: omega.auth.user.plan, heard: plans };
        } finally {
          off();
        }
      });
    }, (value) => assert.deepStrictEqual(value, { plan: 'max', heard: ['premium', 'max'] }));

    test('a change of the counters alone is told to main by no window', async () => {
      return withWindow(async ({ page, heard, main }) => {
        main.currentUser = { uid: bridge.counted.uid };
        await signedInOn(page, bridge.counted);
        const before = heard.pushes.length;

        await write(bridge.counted, { usage: { credits: { monthly: 7 } } });
        await reaches(page, () => window.__omegaInstance.auth.user.usage.credits?.monthly === 7);
        return heard.pushes.length - before;
      });
    }, (value) => assert.strictEqual(value, 0));

    test('a window that has the saved account of its person tells main nothing until it has read their record', async () => {
      return withWindow(async ({ page, another, heard, main }) => {
        const later = await another();
        main.currentUser = { uid: bridge.account.uid };
        await signedInOn(page, bridge.account);
        const copy = await page(() => window.__omegaInstance.storage.get('auth'));
        const before = heard.pushes.length;

        await later(() => {
          const { auth } = window.__omegaInstance;
          const follow = auth._followAccount;
          window.__held = [];
          auth._followAccount = (uid, land) => follow.call(auth, uid, (read) => { window.__held.push(() => land(read)); });
        });
        await later(onEmulators, bridge);
        await later(async ({ email, password }, saved) => {
          const { auth, storage } = window.__omegaInstance;
          // A start that found nobody signed in has just emptied it
          storage.set('auth', saved);
          await auth.signInWithEmailAndPassword(email, password);
        }, bridge.account, copy);
        await waitFor(() => later(() => window.__held.length > 0));
        // Whatever the window told main has landed
        await later(roundTrip);
        const meanwhile = heard.pushes.length - before;

        await later(() => { window.__held.forEach((land) => land()); });
        await waitFor(() => heard.pushes.length > before);
        return { kept: copy.user.uid, meanwhile, pushes: heard.pushes.slice(before).map(({ uid, document }) => [uid, document.subscription.product.id]) };
      });
    }, (value) => assert.deepStrictEqual(value, { kept: signedUp.uid, meanwhile: 0, pushes: [[signedUp.uid, 'premium']] }));

    test('a window whose connection goes tells main nothing, so main keeps the last good account; back again, it tells the change', { timeout: 60000 }, async () => {
      return withWindow(async ({ page, heard, main }) => {
        main.currentUser = { uid: bridge.unread.uid };
        await signedInOn(page, bridge.unread);
        const chrome = omega.windows.get(`auth-bridge-${windows}`).webContents.debugger;
        chrome.attach('1.3');
        await chrome.sendCommand('Network.enable');
        const setOffline = (offline) => chrome.sendCommand('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

        const before = heard.pushes.length;
        await setOffline(true);
        await waitFor(() => page(() => window.__omegaInstance.auth.state.stale), { timeout: 20000 });
        // Whatever the window told main of it has landed
        await page(roundTrip);
        const { user, stale } = omega.auth.state;
        const meanwhile = { pushes: heard.pushes.length - before, plan: user.plan, stale };

        await write(bridge.unread, { subscription: { product: { id: 'max' }, status: 'active' } });
        await setOffline(false);
        await waitFor(() => omega.auth.user.plan === 'max', { timeout: 20000 });
        return meanwhile;
      });
    }, (value) => assert.deepStrictEqual(value, { pushes: 0, plan: 'premium', stale: false }));
  });
});
