// Main-process tests for window-manager bounds persistence, stored as
// windows.<name>.bounds = { x, y, width, height, maximized, fullscreen }. Verified behavior:
//   - createNamed without saved bounds uses config defaults (no x/y → centered)
//   - close persists current bounds
//   - createNamed with saved bounds restores them
//   - off-screen bounds are clamped (position dropped, size kept)
//   - persistBounds: false opts out of save AND restore

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('window-manager bounds persistence (main)', () => {
  inApp('main', ({ test, after, steps, omega }) => {
    const step = steps();
    let win;

    after(() => {
      // Drop everything we wrote so reruns are clean.
      omega.storage.delete('windows.settings.bounds');
      omega.storage.delete('windows.about.bounds');
      omega.storage.delete('windows.bounds-test.bounds');
      // Make sure no test-leftover windows remain.
      ['settings', 'about', 'bounds-test'].forEach((name) => {
        const w = omega.windows.get(name);
        if (w) {
          w._emForceClose = true;
          w.close();
        }
      });
    });

    test('_loadBounds returns null when nothing is saved', step(() => {
      omega.storage.delete('windows.bounds-test.bounds');
      return omega.windows._loadBounds('bounds-test', omega);
    }), (value) => assert.strictEqual(value, null));

    test('_loadBounds returns the saved object', step(() => {
      const saved = { x: 50, y: 60, width: 800, height: 600 };
      omega.storage.set('windows.bounds-test.bounds', saved);
      return { saved, loaded: omega.windows._loadBounds('bounds-test', omega) };
    }), ({ saved, loaded }) => assert.deepStrictEqual(loaded, saved));

    test('_loadBounds rejects malformed entries', step(() => {
      omega.storage.set('windows.bounds-test.bounds', { width: 'oops' });
      const badWidth = omega.windows._loadBounds('bounds-test', omega);

      omega.storage.set('windows.bounds-test.bounds', { width: 50, height: 50 }); // below sanity floor
      return { badWidth, belowFloor: omega.windows._loadBounds('bounds-test', omega) };
    }), ({ badWidth, belowFloor }) => {
      assert.strictEqual(badWidth, null);
      assert.strictEqual(belowFloor, null);
    });

    test('_clampToDisplays drops x/y when off-screen, keeps width/height', step(() => {
      // Way off-screen (huge negative coordinates).
      return omega.windows._clampToDisplays({
        x: -99999, y: -99999, width: 800, height: 600,
      });
    }), (out) => {
      assert.strictEqual(out.x, undefined);
      assert.strictEqual(out.y, undefined);
      assert.strictEqual(out.width, 800);
      assert.strictEqual(out.height, 600);
    });

    test('_clampToDisplays keeps x/y when on-screen', step(() => {
      // Use a primary-display point we know is on-screen: (100, 100).
      return omega.windows._clampToDisplays({
        x: 100, y: 100, width: 800, height: 600,
      });
    }), (out) => {
      assert.strictEqual(out.x, 100);
      assert.strictEqual(out.y, 100);
    });

    test('createNamed restores saved bounds', step(async () => {
      // Pre-seed storage with bounds for the about window.
      const wanted = { x: 120, y: 140, width: 720, height: 540 };
      omega.storage.set('windows.about.bounds', wanted);

      win = await omega.windows.createNamed('about');
      return win.getBounds();
    }), (got) => {
      assert.strictEqual(got.width, 720);
      assert.strictEqual(got.height, 540);
      // x/y depend on the OS chrome (title bars etc.) but should be at least within a few px of what we asked.
      assert.ok(Math.abs(got.x - 120) < 50);
      assert.ok(Math.abs(got.y - 140) < 50);
    });

    test('_saveBoundsNow writes the current bounds to storage', step(() => {
      const created = Boolean(win);

      // Move + resize, then trigger save.
      win.setBounds({ x: 200, y: 220, width: 640, height: 480 });
      omega.windows._saveBoundsNow('about');

      return { created, saved: omega.storage.get('windows.about.bounds') };
    }), ({ created, saved }) => {
      assert.ok(created);
      assert.ok(saved);
      assert.strictEqual(saved.width, 640);
      assert.strictEqual(saved.height, 480);
      assert.strictEqual(saved.maximized, false);
      assert.strictEqual(saved.fullscreen, false);
    });

    test('close flushes the bounds save', step(async () => {
      win.setBounds({ x: 300, y: 300, width: 555, height: 444 });

      const closedPromise = new Promise((r) => {
        if (win.isDestroyed()) return r();
        win.once('closed', r);
      });
      omega.windows.close('about');
      await closedPromise;

      return omega.storage.get('windows.about.bounds');
    }), (saved) => {
      assert.strictEqual(saved.width, 555);
      assert.strictEqual(saved.height, 444);
    });

    test('persistBounds: false → no auto-save on resize, no restore on create', step(async () => {
      // Pre-seed bounds that SHOULD be ignored when persistBounds: false.
      omega.storage.set('windows.about.bounds', { x: 50, y: 60, width: 999, height: 888 });

      // Pass persistBounds via the call-site overrides arg, not a `windows` config block.
      // (The merge order is defaults < JSON config < overrides, so this works whether
      // or not config.windows.about is set.)
      try {
        const created = await omega.windows.createNamed('about', undefined, { persistBounds: false });

        // Saved 999x888 must NOT have been restored: should fall back to config defaults.
        const got = created.getBounds();

        // Now resize and confirm no auto-save fires past the debounce window.
        omega.storage.delete('windows.about.bounds');
        created.setBounds({ x: 30, y: 30, width: 700, height: 500 });
        await new Promise((r) => setTimeout(r, omega.windows.SAVE_DEBOUNCE_MS + 100));
        const afterResize = typeof omega.storage.get('windows.about.bounds');

        const closedPromise = new Promise((r) => created.once('closed', r));
        omega.windows.close('about');
        await closedPromise;

        // close also must NOT have written under persistBounds:false.
        return { got, afterResize, afterClose: typeof omega.storage.get('windows.about.bounds') };
      } finally {
        omega.storage.delete('windows.about.bounds');
      }
    }), ({ got, afterResize, afterClose }) => {
      assert.notStrictEqual(got.width, 999);
      assert.notStrictEqual(got.height, 888);
      assert.strictEqual(afterResize, 'undefined');
      assert.strictEqual(afterClose, 'undefined');
    });
  });
});
