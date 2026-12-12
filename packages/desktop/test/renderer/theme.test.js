// Renderer-layer suite: verifies the `window.desktop.theme` surface and the REAL
// propagation mechanism: main sets nativeTheme.themeSource, this renderer's
// `prefers-color-scheme` media query flips, and matchMedia listeners fire.
// Runs inside a hidden BrowserWindow; the frame is sent into the page as text.

// The last test restores 'system' + clears the persisted override so the
// harness leaves no theme residue for later suites.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('theme surface + matchMedia propagation', () => {
  inApp('renderer', ({ test, steps, waitFor, thrownBy }) => {
    const step = steps();
    const poll = { timeout: 3000, interval: 25 };

    test('window.desktop.theme has get / set / onChange', step(() => {
      return {
        get: typeof window.desktop.theme.get,
        set: typeof window.desktop.theme.set,
        onChange: typeof window.desktop.theme.onChange,
      };
    }), ({ get, set, onChange }) => {
      assert.strictEqual(get, 'function');
      assert.strictEqual(set, 'function');
      assert.strictEqual(onChange, 'function');
    });

    test('get() returns a { source, resolved } pair', step(async () => {
      const state = await window.desktop.theme.get();
      return { state };
    }), ({ state }) => {
      assert.strictEqual(['system', 'light', 'dark'].includes(state.source), true);
      assert.strictEqual(['light', 'dark'].includes(state.resolved), true);
    });

    test('set("dark") flips prefers-color-scheme in this renderer', step(async () => {
      const media = window.matchMedia('(prefers-color-scheme: dark)');

      const state = await window.desktop.theme.set('dark');
      await waitFor(() => media.matches === true, poll);
      return { state, matches: media.matches };
    }), ({ state, matches }) => {
      assert.deepStrictEqual(state, { source: 'dark', resolved: 'dark' });
      assert.strictEqual(matches, true);
    });

    test('set("light") flips it back', step(async () => {
      const media = window.matchMedia('(prefers-color-scheme: dark)');

      const state = await window.desktop.theme.set('light');
      await waitFor(() => media.matches === false, poll);
      return { state, matches: media.matches };
    }), ({ state, matches }) => {
      assert.deepStrictEqual(state, { source: 'light', resolved: 'light' });
      assert.strictEqual(matches, false);
    });

    test('onChange fires on a theme flip and unsubscribes cleanly', step(async () => {
      const events = [];
      const unsub = window.desktop.theme.onChange((payload) => events.push(payload));

      const current = await window.desktop.theme.get();
      const target = current.resolved === 'dark' ? 'light' : 'dark';
      await window.desktop.theme.set(target);

      await waitFor(() => events.length > 0, poll);
      const first = events[0];

      unsub();
      const seen = events.length;
      await window.desktop.theme.set(target === 'dark' ? 'light' : 'dark');
      await new Promise((r) => setTimeout(r, 200));
      return { first, target, seen, after: events.length };
    }), ({ first, target, seen, after }) => {
      assert.deepStrictEqual(first, { resolved: target });
      assert.strictEqual(after, seen);
    });

    test('set() rejects invalid sources', step(async () => {
      return (await thrownBy(() => window.desktop.theme.set('midnight'))) !== null;
    }), (value) => assert.strictEqual(value, true));

    test('restore: back to system + no persisted override left behind', step(async () => {
      const state = await window.desktop.theme.set('system');
      await window.desktop.storage.delete('theme.appearance');
      const has = await window.desktop.storage.has('theme.appearance');
      return { source: state.source, has };
    }), ({ source, has }) => {
      assert.strictEqual(source, 'system');
      assert.strictEqual(has, false);
    });
  });
});
