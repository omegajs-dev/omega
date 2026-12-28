// Main-process tests for lib/auth-persistence.js (pluggable session vault) and
// lib/auth.js's desktop:auth:account-resolved intake (renderer → main account).
// The safeStorage strategy runs REAL (Electron's own encryption + real file under
// userData) when encryption is available in the test environment, on macOS over
// Chromium's pretend keychain, never the login one; adapter logic is covered against
// a real in-memory strategy either way.

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const authPersistence = require('../../../dist/lib/auth-persistence.js');
const { User } = require('../../../dist/vendor/account/index.js');
const { stagedSession } = require('../../../dist/vendor/devkit/test/staged-session.js');

function fakeStrategy() {
  const store = new Map();
  return {
    name: 'fake',
    store,
    async available() { return true; },
    async setItem(k, v) { store.set(k, v); },
    async getItem(k) { return store.has(k) ? store.get(k) : null; },
    async removeItem(k) { store.delete(k); },
  };
}

// An API key and the token of a connected service, as a record holds them.
const SECRETS = ['key-of-the-case', 'access-of-the-case'];

// The plain account fields a case reads back off main's `auth.user`.
const userFacts = (user) => ({
  authenticated: user.authenticated,
  uid: user.uid,
  plan: user.plan,
  betaTester: user.roles?.betaTester,
  displayName: user.profile?.displayName,
});

// What Chromium's pretend macOS keychain makes of a stored ciphertext: the text, or the
// refusal of one the real keychain's key made. Its password is a constant in Chromium.
function openWithPretendKey(stored) {
  const key = crypto.pbkdf2Sync('mock_password', 'saltysalt', 1003, 16, 'sha1');
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
  try {
    // A 3-byte `v10` stands before the ciphertext
    return { opened: Buffer.concat([decipher.update(stored.subarray(3)), decipher.final()]).toString('utf8') };
  } catch (e) {
    return { refused: e.message };
  }
}

describe('auth-persistence (main)', () => {
  inApp('main', ({ test, steps, thrownBy, omega }) => {
    const step = steps();

    test('resolve(): a test run is none, whatever the config says', step(async () => {
      const testing = omega.isTesting();
      omega.config.omega = omega.config.omega || {};
      const orig = omega.config.omega.authPersistence;
      try {
        // Unset, and explicitly asking for the vault, both land on none: the harness
        // never signs a real user in, so it never asks the OS keychain.
        delete omega.config.omega.authPersistence;
        const unset = await authPersistence.resolve(omega);
        const active = authPersistence.getActive();

        omega.config.omega.authPersistence = 'safeStorage';
        const vault = await authPersistence.resolve(omega);

        omega.config.omega.authPersistence = 'none';
        const none = await authPersistence.resolve(omega);
        return { testing, unset, active, vault, none };
      } finally {
        if (orig !== undefined) omega.config.omega.authPersistence = orig;
        else delete omega.config.omega.authPersistence;
        await authPersistence.resolve(omega); // restore the active strategy for later suites
      }
    }), ({ testing, unset, active, vault, none }) => {
      assert.strictEqual(testing, true);
      assert.strictEqual(unset, null);
      assert.strictEqual(active, null);
      assert.strictEqual(vault, null);
      assert.strictEqual(none, null);
    });

    test('register(): validates the strategy surface and adds it to the registry', step(async () => {
      const refusal = thrownBy(() => authPersistence.register('bad', {}));

      authPersistence.register('desktop-test-custom', fakeStrategy());
      try {
        // Selection by config is proven at the build layer, on a production omega instance:
        // under test mode resolve() answers none before it reads a thing.
        return {
          refusal,
          name: authPersistence._strategies['desktop-test-custom'].name,
          available: await authPersistence._strategies['desktop-test-custom'].available(),
        };
      } finally {
        delete authPersistence._strategies['desktop-test-custom'];
      }
    }), ({ refusal, name, available }) => {
      assert.match(refusal, /must implement/);
      assert.strictEqual(name, 'desktop-test-custom');
      assert.strictEqual(available, true);
    });

    test('firebase adapter: _set/_get/_remove round-trip JSON blobs over the strategy', step(async () => {
      const strategy = fakeStrategy();
      const PersistenceClass = authPersistence.buildFirebasePersistence(strategy);
      const p = new PersistenceClass();

      const types = { classType: PersistenceClass.type, instanceType: p.type, available: await p._isAvailable() };

      const blob = { uid: 'u1', stsTokenManager: { refreshToken: 'rt' } };
      await p._set('firebase:authUser:key:omega-auth', blob);
      const stored = await p._get('firebase:authUser:key:omega-auth');

      await p._remove('firebase:authUser:key:omega-auth');
      return {
        ...types,
        blob,
        stored,
        removed: await p._get('firebase:authUser:key:omega-auth'),
        neverSet: await p._get('never-set'),
      };
    }), ({ classType, instanceType, available, blob, stored, removed, neverSet }) => {
      assert.strictEqual(classType, 'LOCAL');
      assert.strictEqual(instanceType, 'LOCAL');
      assert.strictEqual(available, true);
      assert.deepStrictEqual(stored, blob);
      assert.strictEqual(removed, null);
      assert.strictEqual(neverSet, null);
    });

    test('safeStorage strategy: real encrypt/decrypt round-trip + garbage tolerance', step(async () => {
      const { safeStorage } = require('electron');
      // OS vault unavailable in this environment: the round-trip is covered where it is.
      if (!safeStorage?.isEncryptionAvailable?.()) return { vault: false };
      const s = authPersistence._strategies.safeStorage;
      const KEY = 'desktop-test-roundtrip';
      try {
        await s.setItem(KEY, '{"hello":"world"}');
        const readBack = await s.getItem(KEY);

        // On-disk value is ciphertext, not the plaintext.
        const fs = require('fs');
        const raw = fs.readFileSync(s._filePath(), 'utf8');

        // Garbage ciphertext → null (treated as signed out), not a throw.
        const map = JSON.parse(raw);
        const stored = Buffer.from(map[KEY], 'base64');
        map[KEY] = Buffer.from('not-ciphertext').toString('base64');
        fs.writeFileSync(s._filePath(), JSON.stringify(map));
        return {
          vault: true,
          readBack,
          plaintextOnDisk: raw.includes('hello'),
          garbage: await s.getItem(KEY),
          pretendKey: process.platform === 'darwin' ? openWithPretendKey(stored) : null,
        };
      } finally {
        await s.removeItem(KEY);
      }
    }), ({ vault, readBack, plaintextOnDisk, garbage, pretendKey }) => {
      // The pretend keychain is always there, so macOS never leaves the round trip out.
      if (process.platform === 'darwin') assert.strictEqual(vault, true);
      if (!vault) return;
      assert.strictEqual(readBack, '{"hello":"world"}');
      assert.strictEqual(plaintextOnDisk, false);
      assert.strictEqual(garbage, null);
      if (process.platform === 'darwin') {
        assert.deepStrictEqual(pretendKey, { opened: '{"hello":"world"}' }, 'the pretend keychain\'s key opens it, so the real keychain was not asked');
      }
    });

    test('auth account-resolved intake: uid-guarded, lands a User, broadcasts { document } once per change, kept whole in the app\'s store but for its secrets, dropped on sign-out', step(async () => {
      const auth = omega.auth;
      const origAuth = auth._firebaseAuth;
      const origBroadcast = omega.ipc.broadcast;
      const { set: origSet } = omega.storage;
      const broadcasts = [];
      omega.ipc.broadcast = (ch, payload) => { if (ch === 'desktop:auth:plan-changed') broadcasts.push(payload); };
      // Each thing main puts in the app's store, the moment it does
      const written = [];
      omega.storage.set = (...args) => {
        written.push(JSON.stringify(args));
        return origSet.apply(omega.storage, args);
      };

      // What a signed-in renderer pushes: its User's stored document (resolved,
      // metadata stamped) and its identity
      const IDENTITY = { uid: 'u1', email: 'x@y.z', displayName: 'X', photoURL: null, emailVerified: true };
      const DOCUMENT = new User({
        subscription: { product: { id: 'premium' }, status: 'active' },
        roles: { betaTester: true },
        personal: { location: { city: 'London' } },
        api: { clientId: 'client-1', privateKey: SECRETS[0] },
        connections: { twitch: { 77: { token: { access_token: SECRETS[1] }, identity: { id: '77', name: 'X on Twitch' } } } },
      }, IDENTITY).toJSON();

      try {
        // Main signed out → any push is rejected, `user` stays signed out.
        auth._firebaseAuth = stagedSession(null);
        let res = await omega.ipc.invoke('desktop:auth:account-resolved', { uid: 'u1', document: DOCUMENT, identity: IDENTITY });
        const signedOut = { accepted: res.accepted, user: userFacts(auth.user) };

        // Matching uid → main builds its User from the WHOLE document + broadcasts it.
        auth._firebaseAuth = stagedSession({ uid: 'u1', email: 'x@y.z' });
        res = await omega.ipc.invoke('desktop:auth:account-resolved', { uid: 'u1', document: DOCUMENT, identity: IDENTITY });
        const matched = {
          accepted: res.accepted,
          user: userFacts(auth.user),
          broadcasts: broadcasts.length,
          firstBroadcast: broadcasts[0],
          stored: { document: auth.user.toJSON() },
          kept: omega.storage.get('auth'),
        };

        // Identical push → accepted but NO second broadcast.
        await omega.ipc.invoke('desktop:auth:account-resolved', { uid: 'u1', document: DOCUMENT, identity: IDENTITY });
        const repeatBroadcasts = broadcasts.length;

        // The same account again, a brand key's own keys in another order
        await omega.ipc.invoke('desktop:auth:account-resolved', { uid: 'u1', document: { ...DOCUMENT, loyalty: { tier: 'gold', points: 3 } }, identity: IDENTITY });
        const brandKeyBroadcasts = broadcasts.length;
        await omega.ipc.invoke('desktop:auth:account-resolved', { uid: 'u1', document: { ...DOCUMENT, loyalty: { points: 3, tier: 'gold' } }, identity: IDENTITY });
        const reorderedBroadcasts = broadcasts.length;

        // Mismatched uid (stale renderer) → dropped, account intact.
        res = await omega.ipc.invoke('desktop:auth:account-resolved', { uid: 'other', document: { subscription: { product: { id: 'max' }, status: 'active' } } });
        const stale = { accepted: res.accepted, plan: auth.user.plan };

        // Sign-out drops the account.
        auth._handleAuthStateChange(null);
        return {
          signedOut, matched, repeatBroadcasts, brandKeyBroadcasts, reorderedBroadcasts, stale, afterSignOut: { ...userFacts(auth.user), kept: omega.storage.get('auth', null) }, written,
        };
      } finally {
        // A case that failed midway still leaves main signed out for the suites after it
        if (auth.user.authenticated) auth._handleAuthStateChange(null);
        auth._firebaseAuth = origAuth;
        omega.ipc.broadcast = origBroadcast;
        omega.storage.set = origSet;
      }
    }), ({ signedOut, matched, repeatBroadcasts, brandKeyBroadcasts, reorderedBroadcasts, stale, afterSignOut, written }) => {
      assert.strictEqual(signedOut.accepted, false);
      assert.strictEqual(signedOut.user.authenticated, false);
      assert.strictEqual(signedOut.user.plan, 'basic');

      assert.strictEqual(matched.accepted, true);
      assert.strictEqual(matched.user.uid, 'u1');
      assert.strictEqual(matched.user.plan, 'premium');
      assert.strictEqual(matched.user.betaTester, true);
      assert.strictEqual(matched.user.displayName, 'X');
      assert.strictEqual(matched.broadcasts, 1);
      assert.deepStrictEqual(matched.firstBroadcast, matched.stored);
      // What main starts on until it has read, and where it cannot: the whole account, and neither secret at any moment
      const { uid, subscription, personal, api, connections } = matched.kept.user;
      assert.deepStrictEqual([uid, subscription.product.id, personal?.location.city], ['u1', 'premium', 'London']);
      assert.deepStrictEqual([api, connections.twitch[77]], [{ clientId: 'client-1', privateKey: null }, { token: null, identity: { id: '77', name: 'X on Twitch' } }]);
      assert.deepStrictEqual(written.filter((text) => SECRETS.some((secret) => text.includes(secret))), []);

      assert.strictEqual(repeatBroadcasts, 1);
      assert.strictEqual(brandKeyBroadcasts, 2, 'a new brand key is a change');
      assert.strictEqual(reorderedBroadcasts, 2, 'its keys in another order are not');

      assert.strictEqual(stale.accepted, false);
      assert.strictEqual(stale.plan, 'premium');

      assert.strictEqual(afterSignOut.authenticated, false);
      assert.strictEqual(afterSignOut.plan, 'basic');
      assert.strictEqual(afterSignOut.kept, null);
    });
  });
});
