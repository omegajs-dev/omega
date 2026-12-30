// Boot-layer theme test: the app the run boots, its production preload and its
// main view. The preload stamps `<html data-bs-theme>` with the RESOLVED
// appearance and follows main's source flips live. The frame is sent into the
// booted main process as text: each case is self-contained.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('theme: resolved appearance applied to the live page (real bundle)', () => {
  inApp('boot', ({ test, waitFor, omega, require }) => {
    test('page boots with data-bs-theme equal to the resolved appearance', async () => {
      const { BrowserWindow } = require('electron');

      const initialized = omega.theme._initialized;
      const resolvedAtBoot = omega.theme.resolved();

      // Wait for the app's main window + view, then for the applier to land
      // (it applies at DOMContentLoaded).
      const attr = await waitFor(async () => {
        const win = omega.windows.get('main') || BrowserWindow.getAllWindows()[0];
        if (!win || win.isDestroyed() || !win.webContents.getURL().includes('/views/main/')) return null;
        const now = await win.webContents.executeJavaScript('document.documentElement.getAttribute("data-bs-theme")');
        return now === omega.theme.resolved() && now;
      });

      return { initialized, resolvedAtBoot, attr, resolved: omega.theme.resolved() };
    }, ({ initialized, resolvedAtBoot, attr, resolved }) => {
      assert.strictEqual(initialized, true);
      assert.strictEqual(['light', 'dark'].includes(resolvedAtBoot), true);
      assert.strictEqual(attr, resolved);
    });

    test('main-side theme.set() updates the live page attribute (no reload)', async () => {
      const { BrowserWindow } = require('electron');
      const win = omega.windows.get('main') || BrowserWindow.getAllWindows()[0];
      if (!win || win.isDestroyed()) return { window: false };

      const original = omega.theme.get();
      const target = omega.theme.resolved() === 'dark' ? 'light' : 'dark';

      omega.theme.set(target);

      try {
        const attr = await waitFor(async () => {
          const now = await win.webContents.executeJavaScript('document.documentElement.getAttribute("data-bs-theme")');
          return now === target && now;
        });
        return { window: true, attr, target };
      } finally {
        // Restored even when the wait fails, so a failure can't strand the flipped state.
        omega.theme.set(original);
        omega.storage.delete('theme.appearance');
      }
    }, ({ window, attr, target }) => {
      assert.strictEqual(window, true);
      assert.strictEqual(attr, target);
    });

    /**
     * Run `fn` with a page of `html` open in a window of the case's own, with the preload every window of the app
     * has, in an app set to light. `read(source)` answers what that page does, and `mark()` its `data-bs-theme`.
     */
    async function onPage(html, fn) {
      const { BrowserWindow } = require('electron');
      const original = omega.theme.get();
      omega.theme.set('light');
      const win = new BrowserWindow({ show: false, webPreferences: omega.windows.pagePreferences() });
      const read = (source) => win.webContents.executeJavaScript(source);

      try {
        await win.loadURL(`data:text/html,${encodeURIComponent(html)}`);
        return await fn({ read, mark: () => read('document.documentElement.getAttribute("data-bs-theme")') });
      } finally {
        win.destroy();
        // Restored even when the wait fails, so a failure can't strand the flipped state.
        omega.theme.set(original);
        omega.storage.delete('theme.appearance');
      }
    }

    // Somebody else's page in a window of the app has omega's preload too, and no mark
    test('a page without the mark gets none, nor after theme.set()', async () => {
      return onPage('<!doctype html><title>Another site</title>', async ({ read, mark }) => {
        const opened = await mark();
        // Chrome tells its listeners in the order they were set, so this one hears it after the preload's own
        await read(`window.heard = new Promise((resolve) => {
          matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => resolve(true), { once: true });
        }); true`);
        omega.theme.set('dark');
        await read('window.heard');
        return { preload: await read('typeof window.desktop'), opened, turned: await mark() };
      });
    }, (value) => assert.deepStrictEqual(value, { preload: 'object', opened: null, turned: null }));

    test('a page\'s own script that listens with theme.onChange finds the new mark there already, both ways', async () => {
      return onPage(`<!doctype html><html data-bs-theme="system"><body><script>
        window.seen = [];
        window.desktop.theme.onChange(({ resolved }) => {
          window.seen.push({ resolved, mark: document.documentElement.getAttribute('data-bs-theme') });
        });
      </script></body></html>`, async ({ read, mark }) => {
        await waitFor(async () => await mark() === 'light');
        for (const [index, look] of ['dark', 'light'].entries()) {
          omega.theme.set(look);
          await waitFor(async () => await read('window.seen.length') > index);
        }
        return read('window.seen');
      });
    }, (seen) => assert.deepStrictEqual(seen, [{ resolved: 'dark', mark: 'dark' }, { resolved: 'light', mark: 'light' }]));
  });
});
