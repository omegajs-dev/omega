// Build-layer tests for the renderer's auth bridge (`_wireAuthBridge`) against main's
// REAL lib/auth.js handlers, on a REAL renderer instance in plain Node (the bridge is
// ipc in, ipc out, no DOM). Pinned: the sync-request carries the signed-in UID (a drift
// reads as "signed out" silently), every signed-in state pushes `{ uid, document,
// identity }` to main, and the signin/account/signout triggers route to main's channels.
// Two named seams: the backend (`omega.request`, whose wakeup would reach the network)
// and the client's auth state source (`omega.auth.listen`): a real signed-in renderer
// needs the auth emulator, which the e2e-desktop lane drives.

const path = require('path');

const { User } = require('../../../dist/vendor/account/index.js');
const { WAKEUP_ROUTE } = require('@omega.js/client/modules/request.js');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const ROOT = path.join(__dirname, '..', '..', '..', 'dist');
const mainAuth = require(path.join(ROOT, 'lib', 'auth.js'));

// A signed-in renderer's account: the stored document with an active paid plan
const IDENTITY = { uid: 'uid-abc', email: 'a@b.co', displayName: 'Abc', photoURL: 'https://example.com/a.png', emailVerified: true };
const DOCUMENT = { subscription: { product: { id: 'premium' }, status: 'active' } };

/**
 * A fresh renderer instance on a recording bridge. `handle(channel, payload)`
 * answers each ipc.invoke. Returns the instance, the recorded invokes and
 * backend requests, the `timeline` of both in the order the bridge produced
 * them (the wakeup ping's whole point is that it is FIRST), and `deliver`, the
 * client's auth listener the bridge registered.
 * @param {{ uid: string }|null} firebaseUser - the client's Firebase session user.
 * @param {Function} handle - the ipc.invoke answerer.
 * @returns {object} the renderer and its recordings.
 */
function makeRenderer(firebaseUser, handle) {
  const invokes = [];
  const requests = [];
  const timeline = [];
  const listeners = [];

  const desktop = {
    ipc: {
      on: () => () => {},
      invoke: async (channel, payload) => {
        invokes.push({ channel, payload });
        timeline.push(channel);
        return handle(channel, payload);
      },
    },
  };

  // renderer.js reads the global window at load, with no seam to hand it a copy.
  const saved = globalThis.window;
  globalThis.window = { desktop };
  let omega;
  try {
    const { Omega } = require(path.join(ROOT, 'renderer.js'));
    omega = new Omega();
  } finally {
    if (saved === undefined) delete globalThis.window;
    else globalThis.window = saved;
  }

  // The client's Firebase session, as its `firebaseAuth` getter reads it
  omega._firebaseAuth = { currentUser: firebaseUser };
  omega.request = async (url, options = {}) => {
    requests.push({ url, options });
    timeline.push(options.wakeup ? 'wakeup' : url);
  };
  omega.auth.listen = (callback) => {
    listeners.push(callback);
    return () => {};
  };

  const deliver = (state) => listeners.forEach((callback) => callback(state));

  return { omega, invokes, requests, timeline, deliver };
}

/**
 * A click inside an element carrying `className`, handed to the registry's one
 * delegated listener. closest() answers only when the registry's selector names
 * that class, so the class is the registered one.
 * @param {object} omega - the renderer instance.
 * @param {string} className - the trigger class clicked.
 */
function clickTrigger(omega, className) {
  omega.triggers._handleClick({
    target: {
      closest: (selector) => (selector.split(',').includes(`.${className}`)
        ? { classList: { contains: (name) => name === className } }
        : null),
    },
    preventDefault: () => {},
    stopPropagation: () => {},
  });
}

describe('renderer auth bridge: sync-request context UID + the account push main builds its user from', () => {
  const step = steps();

  // Main answers a sync-request that needs a token by POSTing
  // /omega/user/token, the app's first backend call, on a function that is
  // cold at every launch. The ping goes out before the bridge waits on
  // anything, so the cold start burns down while auth settles.
  test('the bridge warms the backend first, then syncs', step(async () => {
    const { omega, requests, timeline } = makeRenderer({ uid: 'uid-abc' }, () => ({ needsSync: false }));

    await omega._wireAuthBridge();

    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].url, WAKEUP_ROUTE);
    assert.strictEqual(requests[0].options.wakeup, true);
    assert.strictEqual(timeline[0], 'wakeup');
    assert.strictEqual(timeline[1], 'desktop:auth:sync-request');
  }));

  test('sync-request carries the signed-in UID as contextUid', step(async () => {
    const { omega, invokes } = makeRenderer({ uid: 'uid-abc' }, () => ({ needsSync: false }));

    await omega._wireAuthBridge();

    const sync = invokes.find((i) => i.channel === 'desktop:auth:sync-request');
    assert.notStrictEqual(sync, undefined);
    assert.strictEqual(sync.payload.contextUid, 'uid-abc');
  }));

  test('sync-request carries null when nobody is signed in', step(async () => {
    const { omega, invokes } = makeRenderer(null, () => ({ needsSync: false }));

    await omega._wireAuthBridge();

    const sync = invokes.find((i) => i.channel === 'desktop:auth:sync-request');
    assert.strictEqual(sync.payload.contextUid, null);
  }));

  test('matching UIDs short-circuit against the real main-side handler: no token round-trip', step(async () => {
    // Main's side is the REAL lib/auth.js handler with its session stubbed to the
    // same user; the only thing under test is whether the renderer's claim matches.
    const origAuth = mainAuth._firebaseAuth;
    mainAuth._firebaseAuth = { currentUser: { uid: 'uid-abc' } };

    try {
      let result = null;
      const { omega } = makeRenderer({ uid: 'uid-abc' }, async (channel, payload) => {
        if (channel !== 'desktop:auth:sync-request') return null;
        result = await mainAuth._handleSyncRequest(payload.contextUid);
        return result;
      });
      let signIns = 0;
      let signOuts = 0;
      omega.auth.signInWithCustomToken = async () => { signIns++; };
      omega.auth.signOut = async () => { signOuts++; };

      await omega._wireAuthBridge();

      assert.strictEqual(result.needsSync, false);
      // The handler's catch ALSO returns needsSync:false (with an error field), so a
      // null contextUid falling through to the token fetch would pass the line above;
      // the absent error is what proves the uid match short-circuited.
      assert.strictEqual(result.error, undefined);
      assert.strictEqual(signIns, 0);
      assert.strictEqual(signOuts, 0);
    } finally {
      mainAuth._firebaseAuth = origAuth;
    }
  }));

  test('the signin and account triggers route a click to main\'s open-flow and open-account channels', step(async () => {
    const { omega, invokes } = makeRenderer(null, () => ({ needsSync: false }));

    await omega._wireAuthBridge();

    clickTrigger(omega, 'omega-signin');
    clickTrigger(omega, 'omega-account');

    const opens = invokes.map((i) => i.channel).filter((channel) => channel.startsWith('desktop:auth:open-'));
    assert.deepStrictEqual(opens, ['desktop:auth:open-flow', 'desktop:auth:open-account']);
  }));

  // The client registers `omega-signout` (the one registration, at
  // initialize); on desktop it signs MAIN out, and this window's own
  // sign-out is the broadcast listener's, so nothing signs out twice.
  // `confirm` is the one seam: Node has no dialog.
  test('the client\'s signout trigger invokes main\'s sign-out channel, and the window does not sign itself out', step(async () => {
    const { omega, invokes } = makeRenderer({ uid: 'uid-abc' }, (channel) => (channel === 'desktop:auth:sign-out' ? { success: true } : { needsSync: false }));
    let localSignOuts = 0;
    const notices = [];
    omega.auth.signOut = async () => { localSignOuts++; };
    omega.utilities.showNotification = (message, type) => notices.push([message, type]);

    await omega._wireAuthBridge();
    omega.auth.setupEventListeners();

    globalThis.confirm = () => true;   // the bridge asks the global confirm, with no seam: set for the click alone
    try {
      clickTrigger(omega, 'omega-signout');
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      delete globalThis.confirm;
    }

    assert.strictEqual(invokes.filter((i) => i.channel === 'desktop:auth:sign-out').length, 1);
    assert.strictEqual(localSignOuts, 0);
    assert.deepStrictEqual(notices, [['Successfully signed out.', 'success']]);
  }));

  // Main's REAL sign-out handler on a signed-in session whose Firebase
  // signOut fails: the click shows the failure notice, never the success one.
  test('the client\'s signout trigger shows the failure notice when main\'s sign-out rejects', step(async () => {
    const saved = { firebaseAuth: mainAuth._firebaseAuth, module: mainAuth._firebaseModule, omega: mainAuth._omega, user: mainAuth.user, state: mainAuth.state };
    mainAuth._firebaseAuth = { currentUser: { uid: 'uid-abc' } };
    mainAuth._firebaseModule = { signOut: async () => { throw new Error('boom'); } };
    mainAuth._omega = { ipc: { broadcast: () => {} } };

    try {
      const { omega } = makeRenderer({ uid: 'uid-abc' }, (channel) => (channel === 'desktop:auth:sign-out' ? mainAuth._handleSignOut() : { needsSync: false }));
      const notices = [];
      omega.utilities.showNotification = (message, type) => notices.push([message, type]);

      await omega._wireAuthBridge();
      omega.auth.setupEventListeners();

      globalThis.confirm = () => true;   // the bridge asks the global confirm, with no seam: set for the click alone
      try {
        clickTrigger(omega, 'omega-signout');
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        delete globalThis.confirm;
      }

      assert.deepStrictEqual(notices, [['Failed to sign out. Please try again.', 'danger']]);
    } finally {
      mainAuth._firebaseAuth = saved.firebaseAuth;
      mainAuth._firebaseModule = saved.module;
      mainAuth._omega = saved.omega;
      mainAuth.user = saved.user;
      mainAuth.state = saved.state;
    }
  }));

  test('a signed-out state pushes nothing', step(async () => {
    const { omega, invokes, deliver } = makeRenderer(null, () => ({ needsSync: false }));

    await omega._wireAuthBridge();
    deliver({ user: new User(), denied: false });
    await Promise.resolve();

    assert.strictEqual(invokes.some((i) => i.channel === 'desktop:auth:account-resolved'), false);
  }));

  test('a signed-in state pushes { uid, document, identity }, and main\'s auth.user is built from it', step(async () => {
    // Main's side is the REAL lib/auth.js intake, on a session holding the same uid
    const saved = { firebaseAuth: mainAuth._firebaseAuth, omega: mainAuth._omega, user: mainAuth.user, state: mainAuth.state };
    const broadcasts = [];
    mainAuth._firebaseAuth = { currentUser: { uid: IDENTITY.uid } };
    mainAuth._omega = { ipc: { broadcast: (channel, payload) => broadcasts.push({ channel, payload }) } };
    mainAuth._land(new User());

    try {
      let pushed = null;
      const { omega, deliver } = makeRenderer({ uid: IDENTITY.uid }, (channel, payload) => {
        if (channel === 'desktop:auth:sync-request') return { needsSync: false };
        if (channel === 'desktop:auth:account-resolved') {
          pushed = payload;
          return mainAuth._handleAccountResolved(payload);
        }
        return null;
      });

      await omega._wireAuthBridge();
      assert.strictEqual(mainAuth.user.authenticated, false);
      assert.strictEqual(mainAuth.user.plan, 'basic');

      const rendererUser = new User(DOCUMENT, IDENTITY);
      deliver({ user: rendererUser, denied: false });
      await Promise.resolve();

      assert.deepStrictEqual(pushed, { uid: IDENTITY.uid, document: rendererUser.toJSON(), identity: IDENTITY });
      assert.strictEqual(mainAuth.user.uid, IDENTITY.uid);
      assert.strictEqual(mainAuth.user.plan, 'premium');
      assert.strictEqual(mainAuth.user.active, true);
      assert.strictEqual(mainAuth.user.profile.displayName, 'Abc');
      assert.deepStrictEqual(mainAuth.user.toJSON(), rendererUser.toJSON());
      assert.deepStrictEqual(broadcasts, [{ channel: 'desktop:auth:plan-changed', payload: { document: rendererUser.toJSON() } }]);
    } finally {
      mainAuth._firebaseAuth = saved.firebaseAuth;
      mainAuth._omega = saved.omega;
      mainAuth.user = saved.user;
      mainAuth.state = saved.state;
    }
  }));
});
