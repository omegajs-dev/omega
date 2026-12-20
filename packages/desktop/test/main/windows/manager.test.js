// Main-process tests for lib/window-manager.js: createNamed, dedup, hide/show/close lifecycle.
//
// Note: createNamed requires src/views/<view>/index.html to exist on disk in the test cwd.
// The harness uses @omega.js/desktop's defaults config but runs from @omega.js/desktop's repo root, where there are no built views.
// So we test the API surface and dedup behavior using the omega instance's electron handle but skip
// actual file-loading in createNamed (it logs an error and returns the BrowserWindow anyway,
// which is enough to verify the registry behavior).

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('window-manager (main)', () => {
  inApp('main', ({ test, steps, thrownBy, omega }) => {
    const step = steps();
    let win;

    test('initialize was called during boot', step(() => {
      return omega.windows._initialized;
    }), (value) => assert.strictEqual(value, true));

    test('list returns empty array when no windows are open', step(() => {
      // skipWindowCreation: true means no window was auto-created.
      return { isArray: Array.isArray(omega.windows.list()), count: omega.windows.list().length };
    }), ({ isArray, count }) => {
      assert.strictEqual(isArray, true);
      assert.strictEqual(count, 0);
    });

    test('get returns null for unknown name', step(() => {
      return omega.windows.get('nonexistent');
    }), (value) => assert.strictEqual(value, null));

    test('createNamed registers a window in the registry (uses about view)', step(async () => {
      // We need a view file. Use @omega.js/desktop's own defaults dir as the cwd-equivalent by setting a custom html path.
      // For simplicity, just verify createNamed creates a BrowserWindow even when the html file is missing
      // (loadFile catches the error; the window object still exists in the registry).
      win = await omega.windows.createNamed('about');
      return {
        created: Boolean(win),
        registered: omega.windows.get('about') === win,
        listed: omega.windows.list(),
      };
    }), ({ created, registered, listed }) => {
      assert.ok(created);
      assert.strictEqual(registered, true);
      assert.ok(listed.includes('about'), `expected ${JSON.stringify(listed)} to include ${JSON.stringify('about')}`);
    });

    test('createNamed dedups: second call returns the same window', step(async () => {
      const again = await omega.windows.createNamed('about');
      return again === win;
    }), (sameWindow) => assert.strictEqual(sameWindow, true));

    test('hide / show do not throw', step(() => {
      omega.windows.hide('about');
      omega.windows.show('about');
      // No assertion beyond "didn't throw": visibility is OS-side state we can't reliably read.
    }));

    // The rehide path must read config.startup.mode safely: a config without a
    // startup block (schema: optional) must not throw inside the hide handler.
    test('_maybeRehideDock survives a config without a startup block', step(() => {
      const orig = omega.config.startup;
      delete omega.config.startup;
      try {
        omega.windows._maybeRehideDock(); // must not throw
        return omega.startup.getMode();
      } finally {
        if (orig !== undefined) omega.config.startup = orig;
      }
    }), (value) => assert.strictEqual(value, 'normal'));

    // ── Test stealth (this harness IS Testing mode, so stealth is active) ────
    test('stealth: app activation suppressed: dock hidden (accessory policy, macOS)', step((t) => {
      if (process.platform !== 'darwin') {
        return t.skip('macOS-only: accessory activation policy / dock');
      }
      // Both the harness entry (at require time) and omega.initialize() (step 1a)
      // hide the dock under the stealth predicate, so the launched test app never
      // activates and never steals keyboard focus.
      const { app } = require('electron');
      return app.dock.isVisible();
    }), (value) => assert.strictEqual(value, false));

    test('stealth surfacing: shown but invisible (opacity 0) and never focused', step(() => {
      const { BrowserWindow } = require('electron');

      const stealth = omega.windows._isStealth();

      const probe = new BrowserWindow({ show: false, width: 120, height: 80 });
      omega.windows._surface(probe, 'stealth-probe');

      // Shown (rendering/timers run like a visible window, NOT hide/minimize,
      // which would occlusion-throttle) but fully transparent and inactive.
      const facts = { stealth, visible: probe.isVisible(), opacity: probe.getOpacity(), focused: probe.isFocused() };

      probe.destroy();
      return facts;
    }), ({ stealth, visible, opacity, focused }) => {
      assert.strictEqual(stealth, true);
      assert.strictEqual(visible, true);
      assert.strictEqual(opacity, 0);
      assert.strictEqual(focused, false);
    });

    test('trafficLightPosition passes through to the BrowserWindow (mac)', step(async () => {
      if (process.platform !== 'darwin') {
        return undefined; // trafficLightPosition is a macOS-only BrowserWindow option
      }

      const probe = await omega.windows.create('tlp-probe', { trafficLightPosition: { x: 26, y: 24 } });
      const created = Boolean(probe);

      const pos = probe.getWindowButtonPosition();

      probe.destroy();
      return { created, pos };
    }), (value) => {
      if (value === undefined) return; // not macOS
      assert.ok(value.created);
      assert.deepStrictEqual(value.pos, { x: 26, y: 24 });
    });

    test('an option passed as undefined reads as its default', step(async () => {
      const probe = await omega.windows.create('width-probe', { width: undefined, persistBounds: false });

      const { width } = probe.getBounds();

      probe.destroy();
      return width;
    }), (value) => assert.strictEqual(value, 800));

    test('a create call naming one nested key keeps the configured one beside it (mac)', step(async () => {
      if (process.platform !== 'darwin') {
        return undefined; // trafficLightPosition is a macOS-only BrowserWindow option
      }

      omega.config.windows = { ...omega.config.windows, 'tlp-merge-probe': { trafficLightPosition: { x: 26, y: 24 } } };
      const probe = await omega.windows.create('tlp-merge-probe', { trafficLightPosition: { y: 40 } });

      const pos = probe.getWindowButtonPosition();

      probe.destroy();
      return pos;
    }), (value) => {
      if (value === undefined) return; // not macOS
      assert.deepStrictEqual(value, { x: 26, y: 40 });
    });

    test('close removes the window from the registry', step(async () => {
      const about = omega.windows.get('about');
      const found = Boolean(about);

      // close fires asynchronously: wait for the 'closed' event rather than guessing a timeout.
      const closedPromise = new Promise((resolve) => {
        if (about.isDestroyed()) return resolve();
        about.once('closed', resolve);
      });

      omega.windows.close('about');
      await closedPromise;

      return { found, after: omega.windows.get('about') };
    }), ({ found, after }) => {
      assert.ok(found);
      assert.strictEqual(after, null);
    });

    test('omega.quit + omega.relaunch exposed and set _allowQuit', step(() => {
      const quit = typeof omega.quit;
      const relaunch = typeof omega.relaunch;
      omega._allowQuit = false;

      // Calling quit({force:true}) should set _allowQuit BEFORE invoking app.quit().
      // We can't actually let app.quit() run mid-test (it'd kill the harness), so we
      // stub electron.app.quit with a noop, observe the flag, then restore.
      const electron = require('electron');
      const origQuit = electron.app.quit;
      electron.app.quit = () => {};
      try {
        omega.quit({ force: true });
        return { quit, relaunch, allowQuit: omega._allowQuit };
      } finally {
        electron.app.quit = origQuit;
        omega._allowQuit = false;
      }
    }), ({ quit, relaunch, allowQuit }) => {
      assert.strictEqual(quit, 'function');
      assert.strictEqual(relaunch, 'function');
      assert.strictEqual(allowQuit, true);
    });

    test('auto-updater installNow flips omega._allowQuit', step(() => {
      omega._allowQuit = false;

      // Force the autoUpdater state to "downloaded" + stub the underlying library
      // so installNow doesn't actually quit the harness.
      const prevState = omega.autoUpdater._state;
      const prevLib   = omega.autoUpdater._library;
      omega.autoUpdater._state = { code: 'downloaded', version: '9.9.9' };
      omega.autoUpdater._library = { quitAndInstall: () => {} };

      try {
        omega.autoUpdater.installNow();
        return omega._allowQuit;
      } finally {
        omega.autoUpdater._state   = prevState;
        omega.autoUpdater._library = prevLib;
        omega._allowQuit = false;
      }
    }), (value) => assert.strictEqual(value, true));

    test('a titleBar word other than inset or native is refused by name, and no window is registered', async () => {
      const refusal = await thrownBy(() => omega.windows.create('probe', { titleBar: 'hidden' }));
      return { refusal, registered: omega.windows.get('probe') };
    }, ({ refusal, registered }) => {
      assert.strictEqual(refusal, 'windows.probe.titleBar is "hidden": it is \'inset\' or \'native\'');
      assert.strictEqual(registered, null);
    });
  });

  // An app of its own: the predicate reads the process per window, and this case tells it to show for good.
  inApp('main', ({ test, omega }) => {
    test('OMEGA_TEST_SHOW=1 opts out: windows surface normally (opacity 1)', () => {
      const { app, BrowserWindow } = require('electron');
      const { applyEnv } = require('../../../dist/vendor/devkit/test/with-env.js');

      const stealthBefore = omega.windows._isStealth();
      applyEnv({ OMEGA_TEST_SHOW: '1' });
      const stealth = omega.windows._isStealth();

      // This probe exercises the real non-stealth _surface branch WITHOUT
      // stealing the developer's keyboard focus mid-run. Two activation
      // paths have to be neutralized (measured on macOS): dock.show() in
      // _ensureDockVisible, avoided by pre-flipping the policy to 'regular', and win.show(), declined by focusable:false.
      if (process.platform === 'darwin') {
        app.setActivationPolicy('regular');
      }
      const probe = new BrowserWindow({ show: false, width: 120, height: 80, x: 0, y: 0, focusable: false });
      omega.windows._surface(probe, 'visible-probe');

      const facts = { stealthBefore, stealth, visible: probe.isVisible(), opacity: probe.getOpacity() };
      probe.destroy();
      return facts;
    }, ({ stealthBefore, stealth, visible, opacity }) => {
      assert.strictEqual(stealthBefore, true);
      assert.strictEqual(stealth, false);
      assert.strictEqual(visible, true);
      assert.strictEqual(opacity, 1);
    });
  });
});
