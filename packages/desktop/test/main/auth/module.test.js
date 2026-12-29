// Main-process tests for lib/auth.js (`omega.auth`): unit-level coverage that doesn't hit Firebase.
//
// Real Firebase integration tests live in integration.test.js (gated on
// extended mode); the sign-in proof itself is the root desktop auth lane, through
// a persona the backend emulator seeds.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { User } = require('../../../dist/vendor/account/index.js');
const { applyEnv } = require('../../../dist/vendor/devkit/test/with-env.js');
const { REFUSED_TOKEN } = require('../../../dist/vendor/devkit/test/sign-in-trips.js');
const { stagedSession } = require('../../../dist/vendor/devkit/test/staged-session.js');
const authPersistence = require('../../../dist/lib/auth-persistence.js');
const { withSignIn, SITE } = require('../../lib/_sign-in-app.js');

// The identity tag LoggerLite puts first on every console line the auth logger writes
const AUTH_TAG = '[@omega.js/desktop:auth]';

// Where a brand's website can stand: its own host, or omega's default address, under a path.
const WEBSITES = ['https://dev-website.invalid', 'https://owner.github.io/repo'];

// The auth emulator ports the emulator gate is handed: the baked map's, and a bumped one. Nothing binds them.
const BAKED_AUTH_PORT = 9099;
const BUMPED_AUTH_PORT = 9199;
const emulatorUrl = (port) => `http://127.0.0.1:${port}`;

// The two cloud configs that carry no apiKey: an empty object, and the
// default config's all-empty-strings shape
const NO_API_KEY_CONFIGS = [
  {},
  {
    apiKey:            '',
    authDomain:        '',
    databaseURL:       '',
    projectId:         '',
    storageBucket:     '',
    messagingSenderId: '',
    appId:             '',
    measurementId:     '',
  },
];

// Re-run auth.initialize on the real omega with `cloudConfig` as cloud.config,
// from a fresh state (uninitialized, Firebase unloaded), then put every field back.
// Answers the warn- and error-level lines the auth logger wrote during initialize,
// whether it left `_firebase` and `_firebaseAuth` empty, and whether signInWithCustomToken('x') fails in that state.
async function initializeWithCloudConfig(omega, cloudConfig) {
  const auth = omega.auth;
  const cloud = omega.config.cloud;
  const saved = {
    config:       cloud.config,
    initialized:  auth._initialized,
    firebase:     auth._firebase,
    firebaseAuth: auth._firebaseAuth,
    module:       auth._firebaseModule,
  };
  // The app door hands no captureConsole, so the auth logger's lines are caught by hand and handed back.
  const realWarn = console.warn;
  const realError = console.error;
  const lines = [];
  const capture = (level) => (...args) => {
    if (args[0] === AUTH_TAG) lines.push(`${level}: ${args.slice(1).join(' ')}`);
  };

  auth._initialized = false;
  auth._firebase = null;
  auth._firebaseAuth = null;
  auth._firebaseModule = null;
  cloud.config = cloudConfig;
  console.warn = capture('warn');
  console.error = capture('error');
  try {
    await auth.initialize(omega);
    console.warn = realWarn;
    console.error = realError;
    return {
      lines,
      firebaseUnloaded: auth._firebase == null,
      firebaseAuth:     auth._firebaseAuth,
      signInFails:      await auth.signInWithCustomToken('x').then(() => false, () => true),
    };
  } finally {
    console.warn = realWarn;
    console.error = realError;
    cloud.config = saved.config;
    auth._initialized = saved.initialized;
    auth._firebase = saved.firebase;
    auth._firebaseAuth = saved.firebaseAuth;
    auth._firebaseModule = saved.module;
  }
}

/**
 * Stage the emulator gate. _getFirebaseAuth resolves firebase through the auth's OWN
 * seams (_firebase / _firebaseModule, filled by _tryLoadFirebase): swapping recording
 * namespaces in drives the real method. The environment is the whole gate.
 * @param {object} auth - The booted `omega.auth`.
 * @returns {{run: Function, connects: object[], restore: Function}} `run(environment, dev)` answers
 *   whether the gate handed back the auth instance; `connects` holds each emulator connect.
 */
function stageEmulatorGate(auth) {
  const saved = {
    _firebase:       auth._firebase,
    _firebaseModule: auth._firebaseModule,
    _firebaseAuth:   auth._firebaseAuth,
    _omega:          auth._omega,
  };
  const connects = [];
  const authInstance = { __auth: true };
  auth._firebase = {
    getApp:        () => { throw new Error('no app'); },
    initializeApp: () => ({ __app: true }),
  };
  auth._firebaseModule = {
    getAuth: () => authInstance,
    connectAuthEmulator: (instance, url) => connects.push({ isAuthInstance: instance === authInstance, url }),
  };

  const run = (environment, dev) => {
    auth._firebaseAuth = null;
    auth._omega = {
      config: { cloud: { config: { apiKey: 'AIza-test', projectId: 'demo-desktop' } }, ...(dev ? { dev } : {}) },
      getEnvironment: () => environment,
      isDevelopment: () => environment === 'development',
      isTesting: () => environment === 'testing',
      isProduction: () => environment === 'production',
    };
    return auth._getFirebaseAuth(null) === authInstance;
  };

  return { run, connects, restore: () => Object.assign(auth, saved) };
}

describe('auth (main, unit)', () => {
  inApp('main', ({ test, before, after, steps, thrownBy, waitFor, omega }) => {
    const step = steps();
    // For this whole app: no port the shell holds reaches the emulator gate.
    before(() => { applyEnv(['OMEGA_AUTH_PORT']); });
    after(async () => {
      await omega.auth._resetForTests();
    });

    test('initialize ran during boot', step(() => {
      return omega.auth._initialized;
    }), (value) => assert.strictEqual(value, true));

    test('initialize with no cloud apiKey writes no warn or error line', step(async () => {
      const runs = [];
      for (const cloudConfig of NO_API_KEY_CONFIGS) {
        const { lines } = await initializeWithCloudConfig(omega, cloudConfig);
        runs.push({ cloudConfig, lines });
      }
      return runs;
    }), (runs) => {
      for (const { cloudConfig, lines } of runs) {
        assert.deepStrictEqual(lines, [], `cloud.config ${JSON.stringify(cloudConfig)}`);
      }
    });

    test('initialize with no cloud apiKey never loads Firebase', step(async () => {
      const runs = [];
      for (const cloudConfig of NO_API_KEY_CONFIGS) {
        const { firebaseUnloaded, firebaseAuth, signInFails } = await initializeWithCloudConfig(omega, cloudConfig);
        runs.push({ cloudConfig, firebaseUnloaded, firebaseAuth, signInFails });
      }
      return runs;
    }), (runs) => {
      for (const { cloudConfig, firebaseUnloaded, firebaseAuth, signInFails } of runs) {
        const label = `cloud.config ${JSON.stringify(cloudConfig)}`;
        assert.strictEqual(firebaseUnloaded, true, `${label}: _firebase`);
        assert.strictEqual(firebaseAuth, null, `${label}: _firebaseAuth`);
        assert.strictEqual(signInFails, true, `${label}: signInWithCustomToken rejects`);
      }
    });

    // The harness booted on the default config, which has no apiKey, so these
    // are the handlers the no-apiKey branch of initialize registered. A window reads its own
    // account, so main has none that answers for it.
    test('IPC handlers are registered', step(() => (
      ['sync-request', 'sign-in', 'sign-out', 'account-resolved', 'get-user'].filter((name) => omega.ipc.hasHandler(`desktop:auth:${name}`))
    )), (names) => assert.deepStrictEqual(names, ['sync-request', 'sign-in', 'sign-out', 'account-resolved']));

    // The public surface is exactly the account, the two ways to read it, and the five
    // session calls; `user` and `listen` hold what the snapshot, plan and roles
    // getters and onAuthChange held.
    test('the public surface: user, getUser, listen, signIn, finishSignIn, signInWithCustomToken, signOut, getIdToken', step(() => {
      const auth = omega.auth;
      const typeOf = (names) => Object.fromEntries(names.map((name) => [name, typeof auth[name]]));
      return {
        present: typeOf(['getUser', 'listen', 'signIn', 'finishSignIn', 'signInWithCustomToken', 'signOut', 'getIdToken']),
        absent: typeOf(['getCurrentUser', 'getResolvedPlan', 'getResolvedRoles', 'onAuthChange', 'handleAuthToken']),
      };
    }), ({ present, absent }) => {
      for (const [name, type] of Object.entries(present)) {
        assert.strictEqual(type, 'function', name);
      }
      for (const [name, type] of Object.entries(absent)) {
        assert.strictEqual(type, 'undefined', name);
      }
    });

    test('user is a signed-out User when nothing is signed in', step(() => {
      // The harness boots without auth; either firebase isn't loaded (no cloud.config
      // in default config) or it is and there's no user. Either way, no renderer has
      // pushed an account, so `user` is the signed-out User.
      const user = omega.auth.user;
      return { isUser: user instanceof User, authenticated: user.authenticated, uid: user.uid, plan: user.plan };
    }), ({ isUser, authenticated, uid, plan }) => {
      assert.ok(isUser);
      assert.strictEqual(authenticated, false);
      assert.strictEqual(uid, null);
      assert.strictEqual(plan, 'basic');
    });

    test('getIdToken returns null when nothing is signed in', step(async () => {
      // Same no-auth harness as the user case above: signed-in token
      // round-trips are the integration suite's domain.
      return omega.auth.getIdToken();
    }), (token) => assert.strictEqual(token, null));

    // A window hands main the uid of its person beside what it asks for: main can be somebody else's by then.
    test('a call of main\'s that names another person than its session is of is refused, and nothing is sent; one that names its own, or nobody, goes out', async () => {
      const { auth } = omega;
      const own = auth._firebaseAuth;
      const sentAs = [];
      const server = require('node:http').createServer((request, response) => {
        sentAs.push(request.headers.authorization ?? null);
        response.setHeader('content-type', 'application/json');
        response.end('{}');
      });
      await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
      const address = `http://127.0.0.1:${server.address().port}/notes`;
      const said = (asking) => asking.then(() => null, ({ code, message }) => ({ code, message }));
      auth._firebaseAuth = stagedSession({ uid: 'bob', getIdToken: async () => 'token-of-bob' });

      try {
        const refused = await Promise.all([
          said(omega.request(address, { method: 'POST', body: {}, uid: 'ada' })),
          said(auth.getIdToken(false, 'ada')),
          said(auth.sessionUser('ada')),
        ]);
        const sentThen = sentAs.length;
        await omega.request(address, { method: 'POST', body: {}, uid: 'bob' });
        await omega.request(address, { method: 'POST', body: {} });
        return { refused, sentThen, sentAs };
      } finally {
        auth._firebaseAuth = own;
        server.closeAllConnections();
        await new Promise((resolve) => { server.close(resolve); });
      }
    }, ({ refused, sentThen, sentAs }) => {
      const changed = { code: 'person-changed', message: 'Somebody else is signed in now, so nothing was sent. Check who is signed in and try again.' };
      assert.deepStrictEqual(refused, [changed, changed, changed]);
      assert.strictEqual(sentThen, 0);
      assert.deepStrictEqual(sentAs, ['Bearer token-of-bob', 'Bearer token-of-bob']);
    });

    test('signInWithCustomToken hands every window the token it signed in with, and rejects with the Firebase error telling none', () => (
      withSignIn({ omega, waitFor }, async ({ refusal }) => {
        const { auth, ipc } = omega;
        const { broadcast } = ipc;
        const handed = [];
        ipc.broadcast = (channel, payload) => {
          if (channel === 'desktop:auth:sign-in-with-token') handed.push(payload);
        };
        try {
          const message = await thrownBy(() => auth.signInWithCustomToken(REFUSED_TOKEN));
          const toRefused = handed.length;
          await auth.signInWithCustomToken('token-1');
          return { rejects: message?.includes(refusal), toRefused, handed };
        } finally {
          ipc.broadcast = broadcast;
        }
      })
    ), (value) => assert.deepStrictEqual(value, { rejects: true, toRefused: 0, handed: [{ token: 'token-1' }] }));

    test('sync-request: same UID → no sync needed', step(async () => {
      // Stub the auth so we control bgUid.
      const origAuth = omega.auth._firebaseAuth;
      omega.auth._firebaseAuth = stagedSession({ uid: 'abc' });
      try {
        const result = await omega.ipc.invoke('desktop:auth:sync-request', { contextUid: 'abc' });
        return result.needsSync;
      } finally {
        omega.auth._firebaseAuth = origAuth;
      }
    }), (needsSync) => assert.strictEqual(needsSync, false));

    test('sync-request: main signed out, renderer signed in → tells renderer to sign out', step(async () => {
      const origAuth = omega.auth._firebaseAuth;
      omega.auth._firebaseAuth = stagedSession(null);
      try {
        const result = await omega.ipc.invoke('desktop:auth:sync-request', { contextUid: 'someone' });
        return { needsSync: result.needsSync, signOut: result.signOut };
      } finally {
        omega.auth._firebaseAuth = origAuth;
      }
    }), ({ needsSync, signOut }) => {
      assert.strictEqual(needsSync, true);
      assert.strictEqual(signOut, true);
    });

    test('sync-request: firebase not loaded → no sync', step(async () => {
      const origAuth = omega.auth._firebaseAuth;
      omega.auth._firebaseAuth = null;
      try {
        const result = await omega.ipc.invoke('desktop:auth:sync-request', { contextUid: null });
        return { needsSync: result.needsSync, reason: result.reason };
      } finally {
        omega.auth._firebaseAuth = origAuth;
      }
    }), ({ needsSync, reason }) => {
      assert.strictEqual(needsSync, false);
      assert.strictEqual(reason, 'firebase-not-loaded');
    });

    test('sign-out IPC answers nothing, with nobody signed in too', step(async () => (
      await omega.ipc.invoke('desktop:auth:sign-out') ?? 'nothing'
    )), (answer) => assert.strictEqual(answer, 'nothing'));

    // A signed-in session whose Firebase signOut fails: the failure reaches the
    // renderer's invoke, and no window is told to sign itself out.
    test('sign-out IPC rejects with the Firebase error when signOut throws', step(async () => {
      const auth = omega.auth;
      const ipc = omega.ipc;
      const saved = {
        firebaseAuth: auth._firebaseAuth,
        module:       auth._firebaseModule,
        broadcast:    ipc.broadcast,
      };
      const broadcasts = [];
      auth._firebaseAuth = stagedSession({ uid: 'uid-signed-in' });
      auth._firebaseModule = { signOut: async () => { throw new Error('boom'); } };
      ipc.broadcast = (channel, payload) => {
        broadcasts.push(channel);
        return saved.broadcast.call(ipc, channel, payload);
      };
      try {
        const message = await thrownBy(() => ipc.invoke('desktop:auth:sign-out'));
        return {
          threw: message !== null,
          message,
          signOutBroadcast: broadcasts.includes('desktop:auth:sign-out'),
        };
      } finally {
        auth._firebaseAuth = saved.firebaseAuth;
        auth._firebaseModule = saved.module;
        ipc.broadcast = saved.broadcast;
      }
    }), ({ threw, message, signOutBroadcast }) => {
      assert.strictEqual(threw, true);
      assert.match(message, /boom/);
      assert.strictEqual(signOutBroadcast, false);
    });

    // A renderer's `omega-signin` trigger, `omega.auth.signIn()` in a window, lands here.
    test('sign-in IPC starts main\'s own sign-in, which opens <website>/signin in the user\'s browser', () => (
      withSignIn({ omega, waitFor }, async ({ opened }) => {
        await omega.ipc.invoke('desktop:auth:sign-in');
        return opened.map((address) => address.split('?')[0]);
      })
    ), (opened) => assert.deepStrictEqual(opened, [`${SITE}/signin`]));

    // A renderer's `omega-account` trigger: the website's /account page, wherever
    // the site stands: at the root of its host, or under a path of it
    test('open-account IPC opens <website>/account in the user\'s browser', async () => {
      const electron = require('electron');
      const opened = [];
      const origOpen = electron.shell.openExternal;
      const origUrl = omega.getWebsiteUrl;
      electron.shell.openExternal = async (url) => { opened.push(url); };
      try {
        for (const site of WEBSITES) {
          omega.getWebsiteUrl = () => site;
          await omega.ipc.invoke('desktop:auth:open-account');
        }
        return opened;
      } finally {
        electron.shell.openExternal = origOpen;
        omega.getWebsiteUrl = origUrl;
      }
    }, (opened) => assert.deepStrictEqual(opened, WEBSITES.map((site) => `${site}/account`)));

    test('listen: a catch-up with the current state after it returns, then every landing, until unsubscribed', step(async () => {
      const auth = omega.auth;
      const heard = [];
      const turn = () => new Promise((resolve) => { setImmediate(resolve); });
      const land = async (identity) => {
        await auth.begin(identity)({ document: {} });
        await turn();
      };
      const off = auth.listen((state) => heard.push(state.user));

      // The catch-up is async: nothing is heard before listen() returns
      const heardAtReturn = heard.length;
      await turn();
      const catchUp = { heard: heard.length, isCurrentUser: heard[0] === auth.user };

      await land({ uid: 'u-listen', email: 'l@x.y' });
      const landing = { heard: heard.length, isLanded: heard[1] === auth.user, uid: auth.user.uid };

      off();
      await land(null);
      return { heardAtReturn, catchUp, landing, heardAfterOff: heard.length, authenticated: auth.user.authenticated };
    }), ({ heardAtReturn, catchUp, landing, heardAfterOff, authenticated }) => {
      assert.strictEqual(heardAtReturn, 0);
      assert.strictEqual(catchUp.heard, 1);
      assert.strictEqual(catchUp.isCurrentUser, true);
      assert.deepStrictEqual(landing, { heard: 2, isLanded: true, uid: 'u-listen' });
      assert.strictEqual(heardAfterOff, 2);
      assert.strictEqual(authenticated, false);
    });

    test('_identity returns the sign-in identity shape (no token)', step(() => {
      return omega.auth._identity({
        uid: 'u1',
        email: 'a@b.com',
        displayName: 'Bob',
        photoURL: 'http://x/p.png',
        emailVerified: true,
        // sensitive stuff that should NOT be exposed
        stsTokenManager: { accessToken: 'SECRET' },
        providerData: ['xxx'],
      });
    }), (snap) => assert.deepStrictEqual(snap, {
      uid: 'u1',
      email: 'a@b.com',
      displayName: 'Bob',
      photoURL: 'http://x/p.png',
      emailVerified: true,
    }));

    test('_identity names a person with no name and no picture as the User of a window does', step(() => {
      return omega.auth._identity({ uid: 'u1', email: 'a@b.com', displayName: null, photoURL: null, emailVerified: true, providerData: [] });
    }), ({ displayName, photoURL }) => {
      assert.strictEqual(displayName, 'a');
      assert.strictEqual(new URL(photoURL).hostname, 'ui-avatars.com');
      assert.strictEqual(photoURL, new User({}, { uid: 'u1', email: 'a@b.com' }).profile.photoURL);
    });

    for (const environment of ['development', 'testing']) {
      test(`auth emulator: a ${environment} run connects, on the port its build carries`, step(() => {
        const { run, connects, restore } = stageEmulatorGate(omega.auth);
        try {
          const isAuthInstance = run(environment, { ports: { auth: BAKED_AUTH_PORT } });

          // Neither channel is a broken artifact, and it says so by name
          // rather than dialling a port nothing identity-checks.
          const message = thrownBy(() => run(environment));
          return { isAuthInstance, message, connects };
        } finally {
          restore();
        }
      }), ({ isAuthInstance, message, connects }) => {
        assert.strictEqual(isAuthInstance, true);
        assert.match(message, /dev port for `auth`/);
        assert.match(message, /bundle task/);
        assert.deepStrictEqual(connects, [{ isAuthInstance: true, url: emulatorUrl(BAKED_AUTH_PORT) }]);
      });
    }

    test('auth emulator: a production run never connects, not even with a port at hand', step(() => {
      const { run, connects, restore } = stageEmulatorGate(omega.auth);
      try {
        return { isAuthInstance: run('production', { ports: { auth: BAKED_AUTH_PORT } }), connects };
      } finally {
        restore();
      }
    }), (value) => assert.deepStrictEqual(value, { isAuthInstance: true, connects: [] }));
  });

  // An app of its own: no Firebase was started in it, and its environment is set here for good.
  inApp('main', ({ test, thrownBy, omega }) => {
    test('a development run whose build carries no emulator port holds no Firebase sign-in: a custom token is refused, and nothing asks the live project', async () => {
      const { auth, config } = omega;
      const asked = [];   // the origin of every request this process sends, the SDK's among them
      require('node:diagnostics_channel').subscribe('undici:request:create', ({ request }) => { asked.push(String(request.origin)); });
      applyEnv({ OMEGA_ENVIRONMENT: 'development', OMEGA_AUTH_PORT: undefined });
      authPersistence.resolve = async () => null;
      Object.assign(config, { cloud: { provider: 'firebase', config: { apiKey: 'a-key', projectId: 'demo-desktop' } }, dev: { ports: {} } });
      auth._initialized = false;
      await auth.initialize(omega);

      const refusal = await thrownBy(() => auth.signInWithCustomToken('a-token'));
      return { holds: Boolean(auth._firebaseAuth), isRefused: refusal !== null, asked: asked.filter((origin) => origin.includes('googleapis.com')) };
    }, (value) => assert.deepStrictEqual(value, { holds: false, isRefused: true, asked: [] }));
  });

  // An app of its own, on a session an earlier run kept: Firebase asks its project about one as it starts.
  inApp('main', ({ test, waitFor, omega }) => {
    test('a development run whose build carries no emulator port leaves the session it kept alone: it is not read, and nothing asks the live project about it', async () => {
      const { auth, config } = omega;
      const asked = [];   // the origin of every request this process sends, the SDK's among them
      const reads = [];   // each key the session store is asked for
      const session = {
        uid: 'u-kept',
        email: 'kept@y.z',
        emailVerified: true,
        isAnonymous: false,
        providerData: [],
        stsTokenManager: { accessToken: 'an-access-token', refreshToken: 'a-refresh-token', expirationTime: Date.now() + 3600000 },
        apiKey: 'a-key',
        appName: 'omega-auth',
      };
      require('node:diagnostics_channel').subscribe('undici:request:create', ({ request }) => { asked.push(String(request.origin)); });
      applyEnv({ OMEGA_ENVIRONMENT: 'development', OMEGA_AUTH_PORT: undefined });
      authPersistence.resolve = async () => ({
        name: 'kept',
        available: async () => true,
        async getItem(key) {
          reads.push(key);
          return JSON.stringify(session);
        },
        async setItem() {},
        async removeItem() {},
      });
      Object.assign(config, { cloud: { provider: 'firebase', config: { apiKey: 'a-key', projectId: 'demo-desktop' } }, dev: { ports: {} } });
      auth._initialized = false;

      await auth.initialize(omega);
      await auth.settled;

      const live = () => asked.filter((origin) => origin.includes('googleapis.com'));
      const isTouched = await waitFor(() => reads.length + live().length > 0, { timeout: 750, interval: 10 }).then(() => true, () => false);
      return { isTouched, reads, live: live(), uid: auth.user.uid };
    }, (value) => assert.deepStrictEqual(value, { isTouched: false, reads: [], live: [], uid: null }));
  });

  // An app of its own: the gate reads the port from the process, set here for good.
  inApp('main', ({ test, omega }) => {
    test('auth emulator: a bumped port arrives on OMEGA_AUTH_PORT, over the baked one', () => {
      applyEnv({ OMEGA_AUTH_PORT: String(BUMPED_AUTH_PORT) });
      const { run, connects } = stageEmulatorGate(omega.auth);
      run('testing', { ports: { auth: BAKED_AUTH_PORT } });
      return connects;
    }, (connects) => assert.deepStrictEqual(connects, [{ isAuthInstance: true, url: emulatorUrl(BUMPED_AUTH_PORT) }]));
  });

  // An app of its own: each case starts main's auth anew, as an app somebody has just opened does.
  inApp('main', ({ test, waitFor, omega }) => {
    const FIREBASE = { apiKey: 'a-key', projectId: 'demo-desktop' };
    const turn = () => new Promise((resolve) => { setImmediate(resolve); });

    // Start it over the real Firebase SDK, and answer what a listener that was there first hears.
    // `strategy` keeps the session, which a test run by itself never does.
    async function start({ cloud, ports = {}, strategy = null }) {
      const { auth, config } = omega;
      applyEnv(['OMEGA_AUTH_PORT']);
      await auth._resetForTests();
      Object.assign(auth, { _initialized: false, _firebaseAuth: null });
      Object.assign(config, { cloud: { provider: 'firebase', config: cloud }, dev: { ports } });
      authPersistence.resolve = async () => strategy;

      const heard = [];
      auth.listen(({ user }) => heard.push(user.authenticated));
      await auth.initialize(omega);
      return heard;
    }

    // First, since one Firebase app takes one way to keep a session
    test('while Firebase still looks for the saved session main holds no account and tells nobody; with none saved the signed-out one lands, once', async () => {
      const asked = Promise.withResolvers();
      const kept = Promise.withResolvers();
      const heard = await start({
        cloud: FIREBASE,
        ports: { auth: BAKED_AUTH_PORT },
        strategy: {
          name: 'held',
          available: async () => true,
          getItem() {
            asked.resolve();
            return kept.promise;
          },
          async setItem() {},
          async removeItem() {},
        },
      });

      await asked.promise;
      await turn();
      const meanwhile = { hasAccount: omega.auth.state !== null, calls: heard.length };
      kept.resolve(null);
      await waitFor(() => heard.length > 0);
      await turn();
      return { meanwhile, heard };
    }, (value) => assert.deepStrictEqual(value, { meanwhile: { hasAccount: false, calls: 0 }, heard: [false] }));

    for (const [named, options] of [
      ['no apiKey in the config', { cloud: {} }],
      ['a Firebase that fails to start, no port named for its emulator', { cloud: FIREBASE }],
    ]) {
      test(`with ${named}, the signed-out account lands and main's listeners hear it once`, async () => {
        const heard = await start(options);
        await turn();
        return { heard, hasAccount: omega.auth.state !== null };
      }, (value) => assert.deepStrictEqual(value, { heard: [false], hasAccount: true }));
    }
  });
});
