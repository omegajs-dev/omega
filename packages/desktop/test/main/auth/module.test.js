// Main-process tests for lib/auth.js (`omega.auth`): unit-level coverage that doesn't hit Firebase.
//
// Real Firebase integration tests live in integration.test.js (gated on
// extended mode); the sign-in proof itself is the root desktop auth lane, through
// a persona the backend emulator seeds.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { User } = require('../../../dist/vendor/account/index.js');
const { applyEnv } = require('../../../dist/vendor/devkit/test/with-env.js');

// The identity tag LoggerLite puts first on every console line the auth logger writes
const AUTH_TAG = '[@omega.js/desktop:auth]';

// The website origin a case stages as the dev build's own.
const DEV_ORIGIN = 'https://dev-website.invalid';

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
// whether it left `_firebase` and `_firebaseAuth` empty, and handleToken('x') in that state.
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
      token:            await auth.handleToken('x'),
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
 * namespaces in drives the real method. isTesting() is the whole gate.
 * @param {object} auth - The booted `omega.auth`.
 * @returns {{run: Function, connects: object[], restore: Function}} `run(isTesting, dev)` answers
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

  const run = (isTesting, dev) => {
    auth._firebaseAuth = null;
    auth._omega = {
      config: { cloud: { config: { apiKey: 'AIza-test', projectId: 'demo-desktop' } }, ...(dev ? { dev } : {}) },
      isTesting: () => isTesting,
    };
    return auth._getFirebaseAuth(null) === authInstance;
  };

  return { run, connects, restore: () => Object.assign(auth, saved) };
}

describe('auth (main, unit)', () => {
  inApp('main', ({ test, before, after, steps, thrownBy, omega }) => {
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
        const { firebaseUnloaded, firebaseAuth, token } = await initializeWithCloudConfig(omega, cloudConfig);
        runs.push({ cloudConfig, firebaseUnloaded, firebaseAuth, token });
      }
      return runs;
    }), (runs) => {
      for (const { cloudConfig, firebaseUnloaded, firebaseAuth, token } of runs) {
        const label = `cloud.config ${JSON.stringify(cloudConfig)}`;
        assert.strictEqual(firebaseUnloaded, true, `${label}: _firebase`);
        assert.strictEqual(firebaseAuth, null, `${label}: _firebaseAuth`);
        assert.deepStrictEqual(token, { success: false, reason: 'firebase-not-loaded' }, label);
      }
    });

    // The harness booted on the default config, which has no apiKey, so these
    // are the handlers the no-apiKey branch of initialize registered
    test('IPC handlers are registered', step(() => ({
      syncRequest: omega.ipc.hasHandler('desktop:auth:sync-request'),
      signOut: omega.ipc.hasHandler('desktop:auth:sign-out'),
      getUser: omega.ipc.hasHandler('desktop:auth:get-user'),
    })), ({ syncRequest, signOut, getUser }) => {
      assert.strictEqual(syncRequest, true);
      assert.strictEqual(signOut, true);
      assert.strictEqual(getUser, true);
    });

    // The public surface is exactly the account, its listener, and the three
    // session calls; `user` and `listen` hold what the snapshot, plan and roles
    // getters and onAuthChange held.
    test('the public surface: user, listen, signOut, getIdToken, handleToken', step(() => {
      const auth = omega.auth;
      const typeOf = (names) => Object.fromEntries(names.map((name) => [name, typeof auth[name]]));
      return {
        present: typeOf(['listen', 'signOut', 'getIdToken', 'handleToken']),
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

    test('handleToken returns no-op result when firebase not loaded', step(async (t) => {
      // The default config has no apiKey, so the harness boot skipped Firebase: _firebaseAuth=null.
      if (omega.auth._firebaseAuth) {
        return t.skip('firebase did load (cloud.config was set): covered by integration tests');
      }
      const r = await omega.auth.handleToken('whatever');
      return { success: r.success, reason: r.reason };
    }), ({ success, reason }) => {
      assert.strictEqual(success, false);
      assert.strictEqual(reason, 'firebase-not-loaded');
    });

    test('handleToken with empty token returns no-token failure', step(async () => {
      // Stub _firebaseAuth so we hit the "no token" branch instead of "firebase-not-loaded."
      const origAuth = omega.auth._firebaseAuth;
      omega.auth._firebaseAuth = { currentUser: null }; // truthy so we pass the firebase check
      try {
        const r = await omega.auth.handleToken('');
        return { success: r.success, reason: r.reason };
      } finally {
        omega.auth._firebaseAuth = origAuth;
      }
    }), ({ success, reason }) => {
      assert.strictEqual(success, false);
      assert.strictEqual(reason, 'no-token');
    });

    test('sync-request: same UID → no sync needed', step(async () => {
      // Stub the auth so we control bgUid.
      const origAuth = omega.auth._firebaseAuth;
      omega.auth._firebaseAuth = { currentUser: { uid: 'abc' } };
      try {
        const result = await omega.ipc.invoke('desktop:auth:sync-request', { contextUid: 'abc' });
        return result.needsSync;
      } finally {
        omega.auth._firebaseAuth = origAuth;
      }
    }), (needsSync) => assert.strictEqual(needsSync, false));

    test('sync-request: main signed out, renderer signed in → tells renderer to sign out', step(async () => {
      const origAuth = omega.auth._firebaseAuth;
      omega.auth._firebaseAuth = { currentUser: null };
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

    test('sign-out IPC succeeds when nothing is signed in', step(async () => {
      const result = await omega.ipc.invoke('desktop:auth:sign-out');
      return result.success;
    }), (success) => assert.strictEqual(success, true));

    // A signed-in session whose Firebase signOut fails: the failure reaches the
    // renderer's invoke, and no window is told to sign itself out.
    test('sign-out IPC rejects with the Firebase error when signOut throws', step(async () => {
      const auth = omega.auth;
      const ipc = omega.ipc;
      const saved = {
        firebaseAuth: auth._firebaseAuth,
        module:       auth._firebaseModule,
        broadcast:    ipc.broadcast,
        user:         auth.user,
        state:        auth.state,
      };
      const broadcasts = [];
      auth._firebaseAuth = { currentUser: { uid: 'uid-signed-in' } };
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
        auth.user = saved.user;
        auth.state = saved.state;
      }
    }), ({ threw, message, signOutBroadcast }) => {
      assert.strictEqual(threw, true);
      assert.match(message, /boom/);
      assert.strictEqual(signOutBroadcast, false);
    });

    test('get-user IPC answers the signed-out account and no identity when no current user', step(async () => {
      const result = await omega.ipc.invoke('desktop:auth:get-user');
      return {
        uid: result.uid,
        identity: result.identity,
        document: result.document,
        stored: omega.auth.user.toJSON(),
        authenticated: new User(result.document).authenticated,
      };
    }), ({ uid, identity, document, stored, authenticated }) => {
      assert.strictEqual(uid, null);
      assert.strictEqual(identity, null);
      assert.deepStrictEqual(document, stored);
      assert.strictEqual(authenticated, false);
    });

    // A renderer's `omega-signin` trigger lands here: main's own sign-in flow.
    // openAuthFlow is stubbed because the real one opens the user's browser.
    test('open-flow IPC runs omega.openAuthFlow()', step(async () => {
      let flows = 0;
      omega.openAuthFlow = async () => { flows++; return { url: `${DEV_ORIGIN}/signin` }; };
      try {
        const result = await omega.ipc.invoke('desktop:auth:open-flow');
        return { flows, result };
      } finally {
        delete omega.openAuthFlow;
      }
    }), ({ flows, result }) => {
      assert.strictEqual(flows, 1);
      assert.deepStrictEqual(result, { url: `${DEV_ORIGIN}/signin` });
    });

    // A renderer's `omega-account` trigger: the website's /account page, on the
    // host getWebsiteUrl() answers (the staged dev origin in this testing run)
    test('open-account IPC opens <website>/account in the user\'s browser', step(async () => {
      const electron = require('electron');
      const opened = [];
      const origOpen = electron.shell.openExternal;
      const origDev = omega.config.dev;
      electron.shell.openExternal = async (url) => { opened.push(url); };
      omega.config.dev = { origin: DEV_ORIGIN };
      try {
        await omega.ipc.invoke('desktop:auth:open-account');
        return opened;
      } finally {
        electron.shell.openExternal = origOpen;
        if (origDev !== undefined) omega.config.dev = origDev; else delete omega.config.dev;
      }
    }), (opened) => assert.deepStrictEqual(opened, [`${DEV_ORIGIN}/account`]));

    test('listen: a catch-up with the current state after it returns, then every landing, until unsubscribed', step(async () => {
      const auth = omega.auth;
      const heard = [];
      const off = auth.listen((state) => heard.push(state.user));

      // The catch-up is async: nothing is heard before listen() returns
      const heardAtReturn = heard.length;
      await Promise.resolve();
      const catchUp = { heard: heard.length, isCurrentUser: heard[0] === auth.user };

      const landed = new User({}, { uid: 'u-listen', email: 'l@x.y' });
      auth._land(landed);
      const landing = { heard: heard.length, isLanded: heard[1] === landed };

      off();
      auth._land(new User());
      return { heardAtReturn, catchUp, landing, heardAfterOff: heard.length, authenticated: auth.user.authenticated };
    }), ({ heardAtReturn, catchUp, landing, heardAfterOff, authenticated }) => {
      assert.strictEqual(heardAtReturn, 0);
      assert.strictEqual(catchUp.heard, 1);
      assert.strictEqual(catchUp.isCurrentUser, true);
      assert.strictEqual(landing.heard, 2);
      assert.strictEqual(landing.isLanded, true);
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

    test('auth emulator: a testing run connects, dev/production never do', step(() => {
      const { run, connects, restore } = stageEmulatorGate(omega.auth);
      try {
        // production / dev shape: no emulator, ever
        const production = { isAuthInstance: run(false), connects: connects.length };

        // testing shape: the port comes from the map the bundle baked, which
        // carries @omega.js/config's classic auth port as its floor.
        const testing = { isAuthInstance: run(true, { ports: { auth: BAKED_AUTH_PORT } }), connects: connects.length };

        // Neither channel is a broken artifact, and it says so by name
        // rather than dialling a port nothing identity-checks.
        const message = thrownBy(() => run(true));
        return { production, testing, threw: message !== null, message, connects };
      } finally {
        restore();
      }
    }), ({ production, testing, threw, message, connects }) => {
      assert.strictEqual(production.isAuthInstance, true);
      assert.strictEqual(production.connects, 0);
      assert.strictEqual(testing.isAuthInstance, true);
      assert.strictEqual(testing.connects, 1);
      assert.strictEqual(threw, true);
      assert.match(message, /dev port for `auth`/);
      assert.match(message, /bundle task/);
      assert.deepStrictEqual(connects, [{ isAuthInstance: true, url: emulatorUrl(BAKED_AUTH_PORT) }]);
    });

    test('deep-link auth/token route is wired to handleToken', step(async () => {
      // The deep-link side has its own suite (deep-link.test.js). Here we verify
      // the integration is actually live: dispatching the route triggers our spy.
      let received = null;
      const orig = omega.auth.handleToken;
      omega.auth.handleToken = async (token) => {
        received = token;
        return { success: true };
      };
      try {
        omega.deepLink.dispatch('myapp://auth/token?authToken=BRIDGE-TEST-TOKEN');
        // Built-in handler is sync up to the await: give it a tick.
        await new Promise((r) => setImmediate(r));
        return received;
      } finally {
        omega.auth.handleToken = orig;
      }
    }), (received) => assert.strictEqual(received, 'BRIDGE-TEST-TOKEN'));
  });

  // An app of its own: the gate reads the port from the process, set here for good.
  inApp('main', ({ test, omega }) => {
    test('auth emulator: a bumped port arrives on OMEGA_AUTH_PORT, over the baked one', () => {
      applyEnv({ OMEGA_AUTH_PORT: String(BUMPED_AUTH_PORT) });
      const { run, connects } = stageEmulatorGate(omega.auth);
      run(true, { ports: { auth: BAKED_AUTH_PORT } });
      return connects;
    }, (connects) => assert.deepStrictEqual(connects, [{ isAuthInstance: true, url: emulatorUrl(BUMPED_AUTH_PORT) }]));
  });
});
