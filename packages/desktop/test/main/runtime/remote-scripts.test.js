// Main-layer tests for lib/remote-scripts.js: boot wiring, URL resolution,
// config gating, hashing, execution, storage round-trips.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('remote-scripts (main)', () => {
  inApp('main', ({ test, after, steps, thrownBy, omega }) => {
    const step = steps();
    after(() => {
      omega.remoteScripts.shutdown();
      omega.storage.set('remoteScripts.lastRun', null);
      omega.remoteScripts.initialize(omega);
    });

    // ─── Boot wiring ────────────────────────────────────────────────────────
    test('remoteScripts module wired on omega + initialized during boot', step(() => ({
      wired: typeof omega.remoteScripts,
      initialized: omega.remoteScripts._initialized,
    })), ({ wired, initialized }) => {
      assert.notStrictEqual(wired, 'undefined');
      assert.strictEqual(initialized, true);
    });

    test('off by default: no config.remoteScripts → lane disabled (no URL, no interval)', step(() => {
      omega.remoteScripts.shutdown();
      const orig = omega.config.remoteScripts;
      delete omega.config.remoteScripts;
      try {
        omega.remoteScripts.initialize(omega);
        return {
          enabled: omega.remoteScripts._enabled,
          url: omega.remoteScripts._url,
          intervalId: omega.remoteScripts._intervalId,
        };
      } finally {
        omega.remoteScripts.shutdown();
        omega.config.remoteScripts = orig;
        omega.remoteScripts.initialize(omega);
      }
    }), ({ enabled, url, intervalId }) => {
      assert.strictEqual(enabled, false);
      assert.strictEqual(url, null);
      assert.strictEqual(intervalId, null);
    });

    test('opted in without explicit url: URL derived from brand.url + /data/scripts/main.js', step(async () => {
      const { freePort } = require('../../../dist/vendor/devkit/test/free-port.js');
      omega.remoteScripts.shutdown();
      const orig = omega.config.remoteScripts;
      const origBrandUrl = omega.config.brand.url;
      // Synthetic loopback brand.url on a port nothing listens on: initialize() fires a
      // real refreshNow(), and in a CONSUMER test run the real brand.url could serve a
      // script this lane would EXECUTE.
      const brandUrl = `http://localhost:${await freePort()}`;
      omega.config.brand.url = brandUrl;
      omega.config.remoteScripts = { enabled: true };
      try {
        omega.remoteScripts.initialize(omega);
        // brand.url is set, so the URL must actually derive: a null here
        // would let the assertion pass vacuously.
        return { brandUrl, url: omega.remoteScripts._url };
      } finally {
        omega.remoteScripts.shutdown();
        omega.config.remoteScripts = orig;
        omega.config.brand.url = origBrandUrl;
        omega.remoteScripts.initialize(omega);
      }
    }), ({ brandUrl, url }) => assert.strictEqual(url, `${brandUrl}/data/scripts/main.js`));

    test('URL override: config.remoteScripts.url wins over brand.url', step(() => {
      omega.remoteScripts.shutdown();
      const orig = omega.config.remoteScripts;
      omega.config.remoteScripts = { enabled: true, url: 'https://override.example/patch.js' };
      try {
        omega.remoteScripts.initialize(omega);
        return omega.remoteScripts._url;
      } finally {
        omega.remoteScripts.shutdown();
        omega.config.remoteScripts = orig;
        omega.remoteScripts.initialize(omega);
      }
    }), (value) => assert.strictEqual(value, 'https://override.example/patch.js'));

    test('transport gate: non-https URL refused (lane disabled), loopback http allowed', step(async () => {
      const { freePort } = require('../../../dist/vendor/devkit/test/free-port.js');
      const orig = omega.config.remoteScripts;
      try {
        omega.remoteScripts.shutdown();
        omega.config.remoteScripts = { enabled: true, url: 'http://insecure.example/patch.js' };
        omega.remoteScripts.initialize(omega);
        const insecureUrl = omega.remoteScripts._url;
        const insecureInterval = omega.remoteScripts._intervalId;

        // A port nothing listens on: initialize() fires a real refreshNow(), and a
        // live port (the web dev server) would have its response body EXECUTED by this lane.
        const loopbackUrl = `http://localhost:${await freePort()}/patch.js`;
        omega.remoteScripts.shutdown();
        omega.config.remoteScripts = { enabled: true, url: loopbackUrl };
        omega.remoteScripts.initialize(omega);
        return { insecureUrl, insecureInterval, loopbackUrl, url: omega.remoteScripts._url };
      } finally {
        omega.remoteScripts.shutdown();
        omega.config.remoteScripts = orig;
        omega.remoteScripts.initialize(omega);
      }
    }), ({ insecureUrl, insecureInterval, loopbackUrl, url }) => {
      assert.strictEqual(insecureUrl, null);
      assert.strictEqual(insecureInterval, null);
      assert.strictEqual(url, loopbackUrl);
    });

    test('enabled=false: skip everything', step(() => {
      omega.remoteScripts.shutdown();
      const orig = omega.config.remoteScripts;
      omega.config.remoteScripts = { enabled: false };
      try {
        omega.remoteScripts.initialize(omega);
        return {
          enabled: omega.remoteScripts._enabled,
          url: omega.remoteScripts._url,
          intervalId: omega.remoteScripts._intervalId,
        };
      } finally {
        omega.remoteScripts.shutdown();
        omega.config.remoteScripts = orig;
        omega.remoteScripts.initialize(omega);
      }
    }), ({ enabled, url, intervalId }) => {
      assert.strictEqual(enabled, false);
      assert.strictEqual(url, null);
      assert.strictEqual(intervalId, null);
    });

    // ─── Hashing ────────────────────────────────────────────────────────────
    test('_hash: stable: same input produces same 16-char hex', step(() => {
      const rs = omega.remoteScripts;
      const h1 = rs._hash('omega.storage.delete("x");');
      const h2 = rs._hash('omega.storage.delete("x");');
      return { h1, h2, type: typeof h1 };
    }), ({ h1, h2, type }) => {
      assert.strictEqual(h1, h2);
      assert.strictEqual(type, 'string');
      assert.strictEqual(h1.length, 16);
    });

    test('_hash: different input produces different hash', step(() => {
      const rs = omega.remoteScripts;
      return { v1: rs._hash('script v1'), v2: rs._hash('script v2') };
    }), ({ v1, v2 }) => assert.notStrictEqual(v1, v2));

    // ─── Execution ──────────────────────────────────────────────────────────
    test('_execute: runs code with omega in scope', step(async () => {
      omega._remoteScriptTestResult = null;
      await omega.remoteScripts._execute('omega._remoteScriptTestResult = 42;');
      const result = omega._remoteScriptTestResult;
      delete omega._remoteScriptTestResult;
      return result;
    }), (value) => assert.strictEqual(value, 42));

    test('_execute: supports async code (await)', step(async () => {
      omega._remoteScriptTestResult = null;
      await omega.remoteScripts._execute(
        'const v = await Promise.resolve(99); omega._remoteScriptTestResult = v;',
      );
      const result = omega._remoteScriptTestResult;
      delete omega._remoteScriptTestResult;
      return result;
    }), (value) => assert.strictEqual(value, 99));

    test('_execute: require is available (e.g. require("path"))', step(async () => {
      omega._remoteScriptTestResult = null;
      await omega.remoteScripts._execute(
        'const path = require("path"); omega._remoteScriptTestResult = typeof path.join;',
      );
      const result = omega._remoteScriptTestResult;
      delete omega._remoteScriptTestResult;
      return result;
    }), (value) => assert.strictEqual(value, 'function'));

    test('_execute: bad code throws (caller catches)', step(async () => {
      const message = await thrownBy(() => omega.remoteScripts._execute('throw new Error("boom");'));
      return { threw: message !== null, message };
    }), ({ threw, message }) => {
      assert.strictEqual(message, 'boom');
      assert.strictEqual(threw, true);
    });

    // ─── Storage round-trips ────────────────────────────────────────────────
    test('getLastRun returns null when no script has run', step(() => {
      omega.storage.set('remoteScripts.lastRun', null);
      return omega.remoteScripts.getLastRun();
    }), (value) => assert.strictEqual(value, null));

    test('clearExecuted wipes stored hash', step(() => {
      omega.storage.set('remoteScripts.lastRun', { hash: 'abc', timestamp: 1 });
      const stored = omega.remoteScripts.getLastRun();
      omega.remoteScripts.clearExecuted();
      return { stored, cleared: omega.remoteScripts.getLastRun() };
    }), ({ stored, cleared }) => {
      assert.deepStrictEqual(stored, { hash: 'abc', timestamp: 1 });
      assert.strictEqual(cleared, null);
    });

    test('refreshNow returns null when disabled', step(async () => {
      omega.remoteScripts.shutdown();
      const orig = omega.config.remoteScripts;
      omega.config.remoteScripts = { enabled: false };
      try {
        omega.remoteScripts.initialize(omega);
        const result = await omega.remoteScripts.refreshNow();
        return result;
      } finally {
        omega.remoteScripts.shutdown();
        omega.config.remoteScripts = orig;
        omega.remoteScripts.initialize(omega);
      }
    }), (value) => assert.strictEqual(value, null));

    // ─── Real-world pipeline simulation ───────────────────────────────────
    test('full pipeline: execute script → storage patched → hash stored → same script skipped → changed script re-runs', step(async () => {
      const rs = omega.remoteScripts;
      rs.clearExecuted();

      const scriptV1 = 'omega.storage.set("remoteScripts._test.patched", true);';
      const scriptV2 = 'omega.storage.set("remoteScripts._test.patched", "v2");';

      // 1. Execute v1: should patch storage
      await rs._execute(scriptV1);
      const hashV1 = rs._hash(scriptV1);
      omega.storage.set('remoteScripts.lastRun', { hash: hashV1, timestamp: Date.now() });

      const patchedV1 = omega.storage.get('remoteScripts._test.patched');
      const storedHash = rs.getLastRun().hash;

      // 2. Same script again: hash matches, should be skipped
      const lastRun = rs.getLastRun();
      const sameHash = rs._hash(scriptV1);

      // 3. Changed script: different hash, would re-run
      const hashV2 = rs._hash(scriptV2);

      await rs._execute(scriptV2);
      const patchedV2 = omega.storage.get('remoteScripts._test.patched');

      // Cleanup
      omega.storage.delete('remoteScripts._test.patched');
      return { patchedV1, storedHash, hashV1, sameHash, lastHash: lastRun.hash, hashV2, patchedV2 };
    }), ({ patchedV1, storedHash, hashV1, sameHash, lastHash, hashV2, patchedV2 }) => {
      assert.strictEqual(patchedV1, true);
      assert.strictEqual(storedHash, hashV1);
      assert.strictEqual(sameHash, lastHash); // dedup would skip
      assert.notStrictEqual(hashV2, hashV1); // proves the hash changes
      assert.strictEqual(patchedV2, 'v2');
    });

    test('shutdown resets all internal state', step(() => {
      omega.remoteScripts.shutdown();
      const rs = omega.remoteScripts;
      const facts = {
        initialized: rs._initialized,
        omegaRef: rs._omega,
        url: rs._url,
        enabled: rs._enabled,
        intervalId: rs._intervalId,
      };
      // Re-init for cleanup handler
      rs.initialize(omega);
      return facts;
    }), ({ initialized, omegaRef, url, enabled, intervalId }) => {
      assert.strictEqual(initialized, false);
      assert.strictEqual(omegaRef, null);
      assert.strictEqual(url, null);
      assert.strictEqual(enabled, false);
      assert.strictEqual(intervalId, null);
    });
  });
});
