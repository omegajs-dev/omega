/**
 * Boot-layer test: this project's REAL built bundle boots and everything this
 * project wires is live in it. The build and renderer layers cover the config
 * and the page in isolation; neither proves `src/main.js` and the three files
 * under `src/integrations/` survive esbuild and run inside a real Electron.
 *
 * NOTE: the frame is sent into the booted app's main process as text, so a case
 * reaches only what the frame hands it (`omega`, `projectRoot`,
 * `frameworkDistRoot`, `distSnapshotBefore`, `require`, `waitFor`), never a name
 * of this file. Each case returns plain facts; its check runs in Node.
 */

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('the playground desktop app boots (real bundle)', () => {
  inApp('boot', ({ test, waitFor, omega, projectRoot, frameworkDistRoot, distSnapshotBefore, require }) => {
    test('omega initialized with the libs this app destructures in src/main.js', async () => {
      // The exact set src/main.js pulls off omega: a lib that stopped
      // being wired would throw there, not here, and only at runtime.
      const libs = ['logger', 'ipc', 'storage', 'windows', 'tray', 'menu', 'contextMenu', 'deepLink', 'autoUpdater', 'auth', 'appState', 'sentry', 'startup'];

      return {
        initialized: omega._initialized,
        libs: Object.fromEntries(libs.map((lib) => [lib, Boolean(omega[lib])])),
      };
    }, ({ initialized, libs }) => {
      assert.strictEqual(initialized, true);
      for (const [lib, wired] of Object.entries(libs)) {
        assert.strictEqual(wired, true, `omega.${lib}`);
      }
    });

    test('src/main.js created the main window on the built main view', async () => {
      const { BrowserWindow } = require('electron');

      // windows.create() runs inside this project's initialize().then(), so wait for it.
      const url = await waitFor(() => {
        const win = omega.windows.get('main') || BrowserWindow.getAllWindows()[0];
        const current = win && !win.isDestroyed() ? win.webContents.getURL() : '';
        return current.includes('/views/main/') && current;
      });

      return { mainWindow: Boolean(omega.windows.get('main')), url };
    }, ({ mainWindow, url }) => {
      assert.strictEqual(mainWindow, true);
      assert.strictEqual(url.includes('/views/main/'), true);
    });

    test('the three integrations under src/integrations/ loaded', async () => {
      // tray/index.js and menu/index.js both call useDefaults(), so the default
      // items being addressable is the proof the definitions ran and rendered.
      // context-menu/index.js is per-event, so nothing is rendered at boot:
      // a loaded consumer definition plus a live menu is the whole surface.
      return {
        trayOpen: omega.tray.has('open'),
        trayQuit: omega.tray.has('quit'),
        menuRendered: omega.menu.isRendered(),
        menuCopy: omega.menu.has('edit/copy'),
        contextMenuCustom: omega.contextMenu.hasCustomDefinition(),
        contextMenuDisabled: omega.contextMenu.isDisabled(),
      };
    }, ({ trayOpen, trayQuit, menuRendered, menuCopy, contextMenuCustom, contextMenuDisabled }) => {
      assert.strictEqual(trayOpen, true);
      assert.strictEqual(trayQuit, true);

      assert.strictEqual(menuRendered, true);
      assert.strictEqual(menuCopy, true);

      assert.strictEqual(contextMenuCustom, true);
      assert.strictEqual(contextMenuDisabled, false);
    });

    test('this boot never asked the OS keychain: auth persistence resolved to none', async () => {
      const path = require('path');
      const fs = require('fs');

      // No `omega.authPersistence` here, so a real launch reads the OS vault. A test
      // run must not: an unsigned Electron has no keychain ACL and parks the run
      // behind a SecurityAgent prompt. The booted bundle's own log is the proof.
      const log = fs.readFileSync(path.join(projectRoot, 'logs', 'runtime.log'), 'utf8');

      return {
        testMode: log.includes('auth persistence: none (test mode)'),
        safeStorage: log.includes('strategy "safeStorage" active'),
      };
    }, ({ testMode, safeStorage }) => {
      assert.strictEqual(testMode, true);
      assert.strictEqual(safeStorage, false);
    });

    test('the boot build left this project\'s real dist/ byte-for-byte unchanged', async () => {
      const path = require('path');
      const distSnapshot = require(path.join(frameworkDistRoot, 'test', 'utils', 'dist-snapshot.js'));

      // `npm start`'s watcher owns dist/; the boot build belongs in
      // .omega/test-app/. The verb fingerprints dist/ before the build and
      // hands it here, so this re-fingerprint from inside the booted app is
      // the proof, taken across the real run.
      const before = distSnapshotBefore.split('\n').filter(Boolean);
      const after  = distSnapshot(path.join(projectRoot, 'dist')).split('\n').filter(Boolean);

      // Both directions, so a deletion counts as a touch too, and the failure
      // names the files rather than printing two enormous fingerprints.
      const beforeSet = new Set(before);
      const afterSet  = new Set(after);
      const touched   = [...after.filter((line) => !beforeSet.has(line)), ...before.filter((line) => !afterSet.has(line))]
        .map((line) => line.split('\t')[0]);

      return [...new Set(touched)].sort().join(', ');
    }, (value) => assert.strictEqual(value, ''));
  });
});
