// Main-layer tests for lib/context.js: session id, deviceId resolution,
// client info, geolocation cache restore + persistence.

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

const MOD_PATH = path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'context.js');

describe('context (main)', () => {
  inApp('main', ({ test, steps, omega }) => {
    const step = steps();

    test('context module wired on omega + initialized during boot', step(() => ({
      wired: omega.context !== undefined,
      initialized: omega.context._initialized,
    })), ({ wired, initialized }) => {
      assert.strictEqual(wired, true);
      assert.strictEqual(initialized, true);
    });

    test('session has id (UUID), startTime (ISO), deviceId (string)', step(() => {
      const { id, startTime, deviceId } = omega.context.session;
      return { id, startTime, deviceId };
    }), ({ id, startTime, deviceId }) => {
      assert.strictEqual(typeof id, 'string');
      assert.strictEqual(id.length, 36);
      assert.strictEqual(typeof startTime, 'string');
      assert.match(startTime, /^\d{4}-\d{2}-\d{2}T/);
      assert.strictEqual(typeof deviceId, 'string');
      assert.strictEqual(deviceId.length > 0, true);
    });

    test('deviceId is stable: re-init preserves the same id', step(async () => {
      const before = omega.context.session.deviceId;
      omega.context.shutdown();
      await omega.context.initialize(omega);
      return { before, after: omega.context.session.deviceId };
    }), ({ before, after }) => assert.strictEqual(after, before));

    // The WIRING, not just the outcome: the shared derivation is what runs,
    // never a walk of desktop's own. The behavior below is identical either
    // way, so this is the assertion that tells the two apart.
    test('deviceId resolution calls the shared core.deriveDeviceId, not a local walk', step(() => {
      const source = fs.readFileSync(MOD_PATH, 'utf8');
      return {
        // Vendored into dist at prepare time, live via the package in a linked
        // monorepo: either specifier is the same module.
        sharedCore: /require\('(\.\.\/vendor\/analytics\/core\.js|@omega\.js\/analytics\/core)'\)/.test(source),
        derives: source.includes('core.deriveDeviceId({'),
        seeded: source.includes('seed: () => context._readFirstMac()'),
        localWalk: source.includes('const id = mac ||'),
      };
    }), ({ sharedCore, derives, seeded, localWalk }) => {
      assert.strictEqual(sharedCore, true);
      assert.strictEqual(derives, true);
      assert.strictEqual(seeded, true);
      assert.strictEqual(localWalk, false);
    });

    // The derivation is @omega.js/analytics' one walk; what desktop owns is the
    // pair injected into it: electron-store, and the MAC seed that hands a
    // wiped install back the id it had before.
    test('deviceId derives from the injected MAC seed and persists to storage', step(async () => {
      const storage = omega.storage;
      const saved = storage.get('context.deviceId');

      try {
        // A wiped install: nothing stored, so the seed decides
        storage.delete('context.deviceId');
        const derived = await omega.context._resolveDeviceId();
        const mac = omega.context._readFirstMac();

        // Persisted on that first resolve, and read back on every one after
        const persisted = storage.get('context.deviceId');

        storage.set('context.deviceId', 'stored-wins-over-the-seed');
        const resolvedAfterStore = await omega.context._resolveDeviceId();
        return { derived, mac, persisted, resolvedAfterStore };
      } finally {
        if (saved) storage.set('context.deviceId', saved);
        else storage.delete('context.deviceId');
      }
    }), ({ derived, mac, persisted, resolvedAfterStore }) => {
      if (mac) {
        assert.strictEqual(derived, mac);
      } else {
        assert.match(derived, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      }
      assert.strictEqual(persisted, derived);
      assert.strictEqual(resolvedAfterStore, 'stored-wins-over-the-seed');
    });

    test('client.platform is set (matches os.platform())', step(() => ({
      platform: omega.context.client.platform,
      expected: require('os').platform(),
    })), ({ platform, expected }) => assert.strictEqual(platform, expected));

    test('client.arch is set', step(() => {
      return omega.context.client.arch;
    }), (arch) => {
      assert.strictEqual(typeof arch, 'string');
      assert.strictEqual(arch.length > 0, true);
    });

    test('client.mobile is false on desktop', step(() => {
      return omega.context.client.mobile;
    }), (value) => assert.strictEqual(value, false));

    test('app.environment matches omega.getEnvironment()', step(() => ({
      environment: omega.context.app.environment,
      expected: omega.getEnvironment(),
    })), ({ environment, expected }) => assert.strictEqual(environment, expected));

    test('app.version matches omega.getVersion()', step(() => ({
      version: omega.context.app.version,
      expected: omega.getVersion(),
    })), ({ version, expected }) => assert.strictEqual(version, expected));

    test('toJSON returns plain JSON snapshot (structured-cloneable)', step(() => {
      const snap = omega.context.toJSON();
      // Must JSON-roundtrip without errors.
      const roundtripped = JSON.parse(JSON.stringify(snap));
      return {
        sections: {
          geolocation: snap.geolocation !== undefined,
          client: snap.client !== undefined,
          session: snap.session !== undefined,
          app: snap.app !== undefined,
        },
        roundtrippedId: roundtripped.session.id,
        sessionId: snap.session.id,
      };
    }), ({ sections, roundtrippedId, sessionId }) => {
      assert.strictEqual(sections.geolocation, true);
      assert.strictEqual(sections.client, true);
      assert.strictEqual(sections.session, true);
      assert.strictEqual(sections.app, true);
      assert.strictEqual(roundtrippedId, sessionId);
    });

    test('_readFirstMac returns null or a MAC-shaped string', step(() => {
      return omega.context._readFirstMac();
    }), (mac) => {
      if (mac !== null) {
        assert.match(mac, /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i);
      }
    });

    test('IPC handler desktop:context:get returns the snapshot', step(async () => {
      const snap = await omega.ipc.invoke('desktop:context:get');
      return {
        sessionId: snap.session.id,
        expectedSessionId: omega.context.session.id,
        platform: snap.client.platform,
        expectedPlatform: omega.context.client.platform,
      };
    }), ({ sessionId, expectedSessionId, platform, expectedPlatform }) => {
      assert.strictEqual(sessionId, expectedSessionId);
      assert.strictEqual(platform, expectedPlatform);
    });
  });
});
