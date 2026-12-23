// Main-process tests for lib/startup.js: launch mode + open-at-login.
//
// Note: in tests the harness passes skipWindowCreation:true, so the main.js
// `applyEarly` and `windows.createNamed` calls aren't exercised; those paths
// are smoke-tested separately via boot-sequence.test.js. Here we test the
// startup module's own surface.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

// Start the lib as a packaged app does on one `startup` value (undefined leaves the section
// out), and answer the launch and whether the OS was asked to open the app at login. Stood in
// for: the one OS call, which would register a login item for whoever runs the suite, and the
// guard that skips it outside production.
async function startPackaged(omega, section) {
  const { app } = require('electron');
  const { config, startup } = omega;
  const { startup: kept } = config;
  const { _isDev: isDev } = startup;
  const { setLoginItemSettings } = app;
  const asked = [];
  app.setLoginItemSettings = (settings) => asked.push(settings);
  startup._isDev = () => false;
  try {
    if (section === undefined) delete config.startup;
    else config.startup = section;
    startup._initialized = false;
    startup.applyEarly();
    await startup.initialize(omega);
    return { mode: startup.getMode(), hidden: startup.isLaunchHidden(), opensAtLogin: asked.some((settings) => settings.openAtLogin) };
  } finally {
    config.startup = kept;
    startup._isDev = isDev;
    app.setLoginItemSettings = setLoginItemSettings;
  }
}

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

    test('setOpenAtLogin hands the OS the login item its object asks for', step(() => {
      const { startup } = omega;
      const { _electron: electron, _isDev: isDev } = startup;
      const asked = [];
      // Stood in for: the one OS call, which would register this app as a login item of whoever
      // runs the suite, and the guard that skips it outside production. Both go back below.
      startup._electron = { app: { setLoginItemSettings: (settings) => asked.push(settings) } };
      startup._isDev = () => false;
      try {
        startup.setOpenAtLogin({ enabled: false, mode: 'normal' });
        startup.setOpenAtLogin({ enabled: true, mode: 'normal' });
        startup.setOpenAtLogin({ enabled: true, mode: 'hidden' });
        startup.setOpenAtLogin(null);
      } finally {
        startup._isDev = isDev;
        startup._electron = electron;
      }
      return asked;
    }), (asked) => assert.deepStrictEqual(asked, [
      { openAtLogin: false, openAsHidden: false, args: [] },
      { openAtLogin: true, openAsHidden: false, args: ['--omega-launched-at-login'] },
      { openAtLogin: true, openAsHidden: true, args: ['--omega-launched-at-login'] },
      // A null is no value: enabled, in the configured mode, as with no argument
      { openAtLogin: true, openAsHidden: true, args: ['--omega-launched-at-login'] },
    ]));

    test('setOpenAtLogin(true) throws a TypeError naming the object form', step(() => {
      try {
        omega.startup.setOpenAtLogin(true);
        return null;
      } catch (e) {
        return { name: e.name, message: e.message };
      }
    }), (thrown) => assert.deepStrictEqual(thrown, { name: 'TypeError', message: 'config.startup.openAtLogin must be an object { enabled, mode }' }));

    test('config.startup.openAtLogin: true throws the same TypeError, and an absent or null one is the default', step(() => {
      const startup = omega.config.startup;
      const had = Object.prototype.hasOwnProperty.call(startup, 'openAtLogin');
      const kept = startup.openAtLogin;
      const read = (value) => {
        if (value === undefined) delete startup.openAtLogin;
        else startup.openAtLogin = value;
        try {
          return { enabled: omega.startup._loginEnabled(), mode: omega.startup._loginMode() };
        } catch (e) {
          return { name: e.name, message: e.message };
        }
      };
      // The app's own config object is shared, so the case puts the key back.
      const answers = { boolean: read(true), disabled: read({ enabled: false }), absent: read(undefined), nulled: read(null) };
      if (had) startup.openAtLogin = kept;
      else delete startup.openAtLogin;
      return answers;
    }), ({ boolean, disabled, absent, nulled }) => {
      assert.deepStrictEqual(boolean, { name: 'TypeError', message: 'config.startup.openAtLogin must be an object { enabled, mode }' });
      assert.strictEqual(disabled.enabled, false);
      assert.deepStrictEqual(absent, { enabled: true, mode: 'hidden' });
      assert.deepStrictEqual(nulled, absent, 'a null is no value, so the app starts on the default');
    });

    test('startup: false keeps the app out of login, and it launches in the normal mode', () => startPackaged(omega, false), (value) => {
      assert.deepStrictEqual(value, { mode: 'normal', hidden: false, opensAtLogin: false });
    });

    test('startup.openAtLogin: false keeps the app out of login, and it launches in the normal mode', () => startPackaged(omega, { openAtLogin: false }), (value) => {
      assert.deepStrictEqual(value, { mode: 'normal', hidden: false, opensAtLogin: false });
    });

    test('no startup section opens the app at login, and it launches in the normal mode', () => startPackaged(omega, undefined), (value) => {
      assert.deepStrictEqual(value, { mode: 'normal', hidden: false, opensAtLogin: true });
    });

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
