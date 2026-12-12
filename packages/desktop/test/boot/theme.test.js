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
  });
});
