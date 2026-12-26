// Main-layer tests for lib/protocol.js: single-instance lock + custom URL scheme.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('protocol (main)', () => {
  inApp('main', ({ test, steps, omega }) => {
    const step = steps();

    test('protocol module is loaded on the omega instance', step(() => ({
      loaded: typeof omega.protocol,
      initialized: omega.protocol._initialized,
    })), ({ loaded, initialized }) => {
      assert.notStrictEqual(loaded, 'undefined');
      assert.strictEqual(initialized, true);
    });

    test('hasSingleInstanceLock returns true (test process owns the lock)', step(() => {
      return omega.protocol.hasSingleInstanceLock();
    }), (value) => assert.strictEqual(value, true));

    test('getSchemes returns brand.id when configured', step(() => {
      const schemes = omega.protocol.getSchemes();
      return { isArray: Array.isArray(schemes), schemes, brandId: omega.config?.brand?.id };
    }), ({ isArray, schemes, brandId }) => {
      assert.strictEqual(isArray, true);
      if (brandId) {
        assert.ok(schemes.includes(brandId), `expected ${JSON.stringify(schemes)} to include ${JSON.stringify(brandId)}`);
      }
    });

    test('getSchemes returns a fresh copy each call (mutation safe)', step(() => {
      const a = omega.protocol.getSchemes();
      const b = omega.protocol.getSchemes();
      return { sameArray: a === b, a, b };
    }), ({ sameArray, a, b }) => {
      assert.strictEqual(sameArray, false); // different array instances
      assert.deepStrictEqual(a, b); // same contents
    });

    test('isOurScheme matches registered scheme', step((t) => {
      const brandId = omega.config?.brand?.id;
      if (!brandId) return t.skip('no brand.id configured');
      return omega.protocol.isOurScheme(`${brandId}://auth/token?t=abc`);
    }), (value) => assert.strictEqual(value, true));

    test('isOurScheme rejects unregistered schemes', step(() => ({
      https: omega.protocol.isOurScheme('https://example.com'),
      imaginary: omega.protocol.isOurScheme('imaginary-scheme://x'),
    })), ({ https, imaginary }) => {
      assert.strictEqual(https, false);
      assert.strictEqual(imaginary, false);
    });

    test('isOurScheme: non-string input returns false (no throw)', step(() => ({
      nullInput: omega.protocol.isOurScheme(null),
      undefinedInput: omega.protocol.isOurScheme(undefined),
      numberInput: omega.protocol.isOurScheme(42),
      objectInput: omega.protocol.isOurScheme({}),
    })), ({ nullInput, undefinedInput, numberInput, objectInput }) => {
      assert.strictEqual(nullInput, false);
      assert.strictEqual(undefinedInput, false);
      assert.strictEqual(numberInput, false);
      assert.strictEqual(objectInput, false);
    });

    test('initialize is idempotent: re-calling does not change schemes', step(async () => {
      const before = omega.protocol.getSchemes();
      await omega.protocol.initialize(omega);
      const after = omega.protocol.getSchemes();
      return { before, after };
    }), ({ before, after }) => assert.deepStrictEqual(after, before));
  });

  // An app of its own for each case below: it starts the lock anew under a config of its own.
  inApp('main', ({ test, omega }) => {
    test('protocol.singleInstance false: the lock is never requested and the process keeps running', () => {
      const { app } = require('electron');
      const { protocol } = omega;
      const request = app.requestSingleInstanceLock;
      let requests = 0;
      app.requestSingleInstanceLock = (...args) => {
        requests += 1;
        return request.apply(app, args);
      };
      omega.config.protocol = { singleInstance: false };
      Object.assign(protocol, { _initialized: false, _hasLock: false });

      protocol.initialize(omega);

      return { requests, hasLock: protocol.hasSingleInstanceLock() };
    }, ({ requests, hasLock }) => {
      assert.strictEqual(requests, 0);
      assert.strictEqual(hasLock, true);
    });
  });

  inApp('main', ({ test, omega }) => {
    // Each start is a production one of that system. The claims are recorded, never made:
    // a real one would hand this machine's links to the test app.
    test('an extra type under `protocols` is a link of the app on every system, and Windows alone claims it at the start', () => {
      const { app } = require('electron');
      const { protocol } = omega;
      const own = Object.getOwnPropertyDescriptor(process, 'platform');
      const seen = {};
      omega.config.protocols = [{ name: 'Files', schemes: ['myapp-files'] }];
      omega.isProduction = () => true;
      try {
        for (const system of ['win32', 'darwin', 'linux']) {
          const claimed = [];
          app.setAsDefaultProtocolClient = (scheme) => claimed.push(scheme) > 0;
          Object.defineProperty(process, 'platform', { ...own, value: system });
          protocol._initialized = false;
          protocol.initialize(omega);
          seen[system] = { claimed, known: protocol.getSchemes() };
        }
        return seen;
      } finally {
        // A process has one platform, which Electron's own code reads until the app has ended
        Object.defineProperty(process, 'platform', own);
      }
    }, (seen) => {
      const known = ['myapp', 'myapp-files'];
      assert.deepStrictEqual(seen, {
        win32: { claimed: known, known },
        darwin: { claimed: ['myapp'], known },
        linux: { claimed: ['myapp'], known },
      });
    });
  });

  inApp('main', ({ test, omega }) => {
    // The harness's parent process stands in for a holder still alive at launch
    test('a launch that finds a live holder and gets the lock logs the takeover', () => {
      const fs = require('fs');
      const path = require('path');
      const { app } = require('electron');
      const LoggerLite = require('../../../dist/lib/logger-lite.js');
      const { protocol } = omega;
      const holderFile = path.join(app.getPath('userData'), 'single-instance-holder.pid');
      const line = `single-instance lock taken over from a holder that exited (pid ${process.ppid})`;
      const count = () => fs.readFileSync(LoggerLite.getLogFilePath(), 'utf8').split('\n').filter((l) => l.includes(line)).length;

      const before = count();
      fs.writeFileSync(holderFile, String(process.ppid));
      protocol._initialized = false;

      protocol.initialize(omega);

      return {
        hasLock: protocol.hasSingleInstanceLock(),
        before,
        after: count(),
        holder: fs.readFileSync(holderFile, 'utf8'),
        pid: String(process.pid),
      };
    }, ({ hasLock, before, after, holder, pid }) => {
      assert.strictEqual(hasLock, true);
      assert.strictEqual(after, before + 1);
      assert.strictEqual(holder, pid);
    });
  });
});
