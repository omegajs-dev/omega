// Boot-layer suite: the app the run boots (the package's own run boots the bundled
// fixture, src/test/fixtures/consumer-app) built into a real main.bundle.js and booted
// in Electron. The frame is sent into the booted app's main process as text: a case
// reaches the handed `omega`, `projectRoot`, `appRoot`, `distSnapshotBefore` and `require`.

const assert = require('node:assert/strict');
const { describe, inApp, fixtureOnly } = require('@omega.js/desktop/test');

describe('fixture consumer app: boots end-to-end (real bundle)', () => {
  inApp('boot', ({ test, waitFor, omega, projectRoot, appRoot, distSnapshotBefore, require }) => {
    test('omega initialized with all core libs wired', async () => {
      const libs = {};
      for (const lib of ['storage', 'ipc', 'windows', 'tray', 'menu', 'contextMenu', 'auth']) {
        libs[lib] = Boolean(omega[lib]);
      }
      return { present: Boolean(omega), initialized: omega._initialized, libs };
    }, ({ present, initialized, libs }) => {
      assert.ok(present);
      assert.strictEqual(initialized, true);
      for (const [lib, wired] of Object.entries(libs)) {
        assert.strictEqual(wired, true, lib);
      }
    });

    test('the fixture main.js created the main window and loaded the built view', async () => {
      const { BrowserWindow } = require('electron');

      // windows.create() runs inside the consumer's initialize().then(); wait for it.
      const url = await waitFor(() => {
        const win = omega.windows.get('main') || BrowserWindow.getAllWindows()[0];
        const loaded = win && !win.isDestroyed() ? win.webContents.getURL() : '';
        return loaded.includes('/views/main/') && loaded;
      });

      return { mainWindow: Boolean(omega.windows.get('main')), url };
    }, ({ mainWindow, url }) => {
      assert.strictEqual(mainWindow, true);
      assert.strictEqual(url.includes('/views/main/'), true);
    });

    test('test stealth: app activation suppressed, dock hidden (macOS)', async (t) => {
      if (process.platform !== 'darwin') {
        return t.skip('accessory activation policy / dock is macOS-only');
      }
      // omega.initialize step 1a hides the dock under the stealth predicate,
      // so the spawned consumer app never activates and never steals keyboard
      // focus from the developer's editor.
      const { app } = require('electron');
      return { dockVisible: app.dock.isVisible(), testing: omega.isTesting() };
    }, ({ dockVisible, testing }) => {
      assert.strictEqual(dockVisible, false);
      assert.strictEqual(testing, true);
    });

    test('the bundle task produced the real production bundle + view on disk', async () => {
      const fs = require('fs');
      const path = require('path');
      return {
        bundle: fs.existsSync(path.join(appRoot, 'dist', 'main.bundle.js')),
        view: fs.existsSync(path.join(appRoot, 'dist', 'views', 'main', 'index.html')),
      };
    }, ({ bundle, view }) => {
      assert.strictEqual(bundle, true);
      assert.strictEqual(view, true);
    });

    // The fixture's renderer entry imports the vendored app-shell module through
    // the `__main_assets__` alias. Its declarative contract showing up in the built
    // bundle proves the chain: esbuild alias to @omega.js/desktop's vendored dist asset.
    test('renderer bundle carries the vendored app-shell module via __main_assets__', async () => {
      const fs = require('fs');
      const path = require('path');
      const bundle = fs.readFileSync(path.join(appRoot, 'dist', 'assets', 'js', 'components', 'main.bundle.js'), 'utf8');

      return { toggle: bundle.includes('data-shell-toggle'), dismiss: bundle.includes('data-shell-dismiss') };
    }, ({ toggle, dismiss }) => {
      assert.strictEqual(toggle, true);
      assert.strictEqual(dismiss, true);
    });

    // The lane spawns this child with OMEGA_ENVIRONMENT=testing, and the artifact
    // it boots was BUILT production. The proof is a gate that writes to the log:
    // main.js moves userData to its `(Testing)` path in a test run alone, and
    // records the move as `(testing mode, ...)`.
    test('the booted app runs in the lane environment, not the one baked into its bundle', async () => {
      const fs = require('fs');
      const path = require('path');

      const testing = omega.isTesting();
      const environment = omega.config.environment;
      const log = fs.readFileSync(path.join(projectRoot, 'logs', 'runtime.log'), 'utf8');
      return { testing, environment, logged: log.includes('(testing mode, ') };
    }, ({ testing, environment, logged }) => {
      assert.strictEqual(testing, true);
      assert.strictEqual(environment, 'production');   // the artifact IS a production build
      assert.strictEqual(logged, true);
    });

    test('case-165 a run(ctx) boot case reads ctx.omega, ctx.appRoot and ctx.distSnapshotBefore', async () => {
      const path = require('path');
      return {
        initialized: omega._initialized,
        appRoot,
        stagedRoot: path.join(projectRoot, '.omega', 'test-app'),
        snapshotType: typeof distSnapshotBefore,
      };
    }, ({ initialized, appRoot: root, stagedRoot, snapshotType }) => {
      assert.strictEqual(initialized, true);
      assert.strictEqual(root, stagedRoot);
      assert.strictEqual(snapshotType, 'string');
    });
  });

  // These read what only the fixture holds: no cloud apiKey, and a main view that
  // hands its instance and createShell to the window. The frame is text, so the
  // skip sits on its own inApp call, never on a case inside it.
  describe('on the bundled fixture app', { skip: fixtureOnly() }, () => {
    inApp('boot', ({ test, waitFor, omega, projectRoot, require }) => {
      // The fixture's `cloud.config` carries no apiKey: a brand with no cloud.
      // Auth skips Firebase there, so the booted app's log holds no error from it.
      test('a boot with no cloud apiKey writes no error line from auth', async () => {
        const fs = require('fs');
        const path = require('path');

        const log = fs.readFileSync(path.join(projectRoot, 'logs', 'runtime.log'), 'utf8');
        const authErrors = log.split('\n').filter((line) => /\[error\]\s+\(auth\)/.test(line));
        return authErrors;
      }, (value) => assert.deepStrictEqual(value, []));

      // A page has no `process`, so its instance reads the baked word. The preload
      // hands the running one over on `window.desktop`, and the renderer bootstrap
      // applies it, so this window answers what main answers.
      test('the main window renderer answers the lane environment too', async () => {
        const { BrowserWindow } = require('electron');

        // The window is created in the consumer's initialize().then(), and its
        // bootstrap sets the config a moment later: wait for both.
        let win = null;
        const answer = await waitFor(async () => {
          win = omega.windows.get('main') || BrowserWindow.getAllWindows()[0];
          if (!win || win.isDestroyed() || win.webContents.isLoading()) return null;
          return win.webContents.executeJavaScript(
            'window.__omegaInstance && window.__omegaInstance.config.environment ? window.__omegaInstance.getEnvironment() : null',
          );
        });

        const baked = await win.webContents.executeJavaScript('window.OMEGA_BUILD_JSON.config.environment');
        const bridged = await win.webContents.executeJavaScript('window.desktop.environment');

        return { baked, bridged, answer };
      }, ({ baked, bridged, answer }) => {
        assert.strictEqual(baked, 'production');     // what the build baked
        assert.strictEqual(bridged, 'testing');      // what the preload read off the lane
        assert.strictEqual(answer, 'testing');       // what the renderer's instance answers
      });

      // The renderer builds `omega.shell` from ITSELF with the vendored app
      // shell's createShell(omega), exactly as web builds it; the fixture binds
      // the same export through the `__main_assets__` alias.
      test('the main window renderer carries omega.shell, built by createShell(omega)', async () => {
        const { BrowserWindow } = require('electron');

        return waitFor(async () => {
          const win = omega.windows.get('main') || BrowserWindow.getAllWindows()[0];
          if (!win || win.isDestroyed() || win.webContents.isLoading()) return null;
          return win.webContents.executeJavaScript(`(() => {
              const instance = window.__omegaInstance;
              if (!instance || !instance.shell) return null;
              // This view carries no shell markup, so a new one off the instance is the inert API.
              const built = window.__omegaCreateShell(instance);
              const methods = (shell) => Object.keys(shell).filter((name) => typeof shell[name] === 'function').sort();
              return { own: methods(instance.shell), built: methods(built), collapsed: built.isCollapsed(), desktopIsBridge: instance.desktop === window.desktop };
            })()`);
        });
      }, ({ own, built, collapsed, desktopIsBridge }) => {
        const api = ['isCollapsed', 'isOpen', 'setCollapsed', 'setOpen', 'toggleCollapsed', 'toggleOpen'];
        assert.deepStrictEqual(own, api);
        assert.deepStrictEqual(built, api);
        assert.strictEqual(collapsed, false);
        assert.strictEqual(desktopIsBridge, true);
      });
    });
  });
});
