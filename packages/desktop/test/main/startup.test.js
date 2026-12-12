// Main-process tests for lib/startup.js: launch mode + open-at-login.
//
// Note: in tests the harness passes skipWindowCreation:true, so the main.js
// `applyEarly` and `windows.createNamed` calls aren't exercised; those paths
// are smoke-tested separately via boot-sequence.test.js. Here we test the
// startup module's own surface.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('startup (main)', () => {
  inApp('main', ({ test, after, steps, omega }) => {
    const step = steps();
    after(() => {
      // Restore default mode so no later suite is affected.
      if (omega.config?.startup) {
        omega.config.startup.mode = 'normal';
      }
    });

    test('initialize ran during boot', step(() => {
      return omega.startup._initialized;
    }), (value) => assert.strictEqual(value, true));

    test('getMode returns "normal" by default', step(() => {
      omega.config.startup.mode = 'normal';
      return omega.startup.getMode();
    }), (value) => assert.strictEqual(value, 'normal'));

    test('getMode honors valid values', step(() => {
      return ['normal', 'hidden'].map((mode) => {
        omega.config.startup.mode = mode;
        return { mode, got: omega.startup.getMode() };
      });
    }), (value) => {
      for (const { mode, got } of value) {
        assert.strictEqual(got, mode);
      }
    });

    test('getMode falls back to "normal" for unknown values', step(() => {
      omega.config.startup.mode = 'banana';
      return omega.startup.getMode();
    }), (value) => assert.strictEqual(value, 'normal'));

    test('getMode rejects deprecated tray-only as unknown (falls back to normal)', step(() => {
      // tray-only is not a valid mode: hidden covers it.
      omega.config.startup.mode = 'tray-only';
      return omega.startup.getMode();
    }), (value) => assert.strictEqual(value, 'normal'));

    test('isLaunchHidden true for hidden, false for normal', step(() => {
      omega.config.startup.mode = 'normal';
      const normal = omega.startup.isLaunchHidden();
      omega.config.startup.mode = 'hidden';
      return { normal, hidden: omega.startup.isLaunchHidden() };
    }), ({ normal, hidden }) => {
      assert.strictEqual(normal, false);
      assert.strictEqual(hidden, true);
    });

    test('applyEarly is a no-op outside hidden mode', step(() => {
      omega.config.startup.mode = 'normal';
      // Just confirm it doesn't throw.
      omega.startup.applyEarly();
    }));

    test('applyEarly does not throw for hidden mode', step(() => {
      omega.config.startup.mode = 'hidden';
      omega.startup.applyEarly();
    }));

    test('isOpenAtLogin returns a boolean (or null on platforms without support)', step(() => {
      const v = omega.startup.isOpenAtLogin();
      return v === null || typeof v === 'boolean';
    }), (value) => assert.strictEqual(value, true));

    test('setOpenAtLogin runs without throwing', step(() => {
      // Set to false to avoid actually registering the test harness for login on the dev box.
      omega.startup.setOpenAtLogin(false);
    }));

    test('setOpenAtLogin accepts the object form { enabled, mode }', step(() => {
      // Object form should not throw and should round-trip the args/openAsHidden flags.
      omega.startup.setOpenAtLogin({ enabled: false, mode: 'normal' });
      omega.startup.setOpenAtLogin({ enabled: true,  mode: 'hidden' });
      // Restore to disabled at end so we don't leave the test harness as a login item.
      omega.startup.setOpenAtLogin(false);
    }));

    test('wasLaunchedAtLogin returns a boolean', step(() => {
      return typeof omega.startup.wasLaunchedAtLogin();
    }), (value) => assert.strictEqual(value, 'boolean'));

    test('dev mode never registers open-at-login (and clears prior registration)', step(() => {
      // The harness runs unpackaged, so initialize() must have force-OFF'd the login item.
      // Confirm the current OS state reflects that: getLoginItemSettings should report
      // openAtLogin: false. (Note: returns null on platforms without LoginItemSettings.)
      return omega.startup.isOpenAtLogin();
    }), (live) => {
      if (live !== null) {
        assert.strictEqual(live, false);
      }
    });
  });
});
