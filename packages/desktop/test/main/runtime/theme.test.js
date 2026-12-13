// Main-process tests for lib/theme.js: source/resolved round-trip, nativeTheme
// wiring, persistence, change events (with dedupe), IPC handlers, validation.
//
// `omega` is a fully-initialized @omega.js/desktop main instance. Every test that mutates the theme
// restores it; the after hook resets to the pre-suite source and clears the persisted
// override so later suites (and re-runs) start clean.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

let originalSource = null;

describe('theme (main)', () => {
  inApp('main', ({ test, after, steps, thrownBy, omega }) => {
    const step = steps();
    after(async () => {
      if (originalSource) {
        omega.theme.set(originalSource);
      }
      omega.storage.delete('theme.appearance');
    });

    test('omega.theme is initialized with the full API surface', step(() => {
      originalSource = omega.theme.get();
      return {
        initialized: omega.theme._initialized,
        get: typeof omega.theme.get,
        set: typeof omega.theme.set,
        resolved: typeof omega.theme.resolved,
        onChange: typeof omega.theme.onChange,
      };
    }), ({ initialized, get, set, resolved, onChange }) => {
      assert.strictEqual(initialized, true);
      assert.strictEqual(get, 'function');
      assert.strictEqual(set, 'function');
      assert.strictEqual(resolved, 'function');
      assert.strictEqual(onChange, 'function');
    });

    test('get() returns a valid source and resolved() a concrete appearance', step(() => ({
      source: omega.theme.get(),
      resolved: omega.theme.resolved(),
    })), ({ source, resolved }) => {
      assert.strictEqual(['system', 'light', 'dark'].includes(source), true);
      assert.strictEqual(['light', 'dark'].includes(resolved), true);
    });

    test('set("dark") drives nativeTheme.themeSource, resolution, and persistence', step(() => {
      const { nativeTheme } = require('electron');
      omega.theme.set('dark');
      return {
        source: omega.theme.get(),
        resolved: omega.theme.resolved(),
        themeSource: nativeTheme.themeSource,
        dark: nativeTheme.shouldUseDarkColors,
        stored: omega.storage.get('theme.appearance'),
      };
    }), ({ source, resolved, themeSource, dark, stored }) => {
      assert.strictEqual(source, 'dark');
      assert.strictEqual(resolved, 'dark');
      assert.strictEqual(themeSource, 'dark');
      assert.strictEqual(dark, true);
      assert.strictEqual(stored, 'dark');
    });

    test('set("light") flips the resolution', step(() => {
      omega.theme.set('light');
      return {
        source: omega.theme.get(),
        resolved: omega.theme.resolved(),
        stored: omega.storage.get('theme.appearance'),
      };
    }), ({ source, resolved, stored }) => {
      assert.strictEqual(source, 'light');
      assert.strictEqual(resolved, 'light');
      assert.strictEqual(stored, 'light');
    });

    test('set("system") returns to following the OS', step(() => {
      const { nativeTheme } = require('electron');
      omega.theme.set('system');
      return {
        source: omega.theme.get(),
        themeSource: nativeTheme.themeSource,
        resolved: omega.theme.resolved(),
        osResolved: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
      };
    }), ({ source, themeSource, resolved, osResolved }) => {
      assert.strictEqual(source, 'system');
      assert.strictEqual(themeSource, 'system');
      // In system mode the resolution is whatever the OS says: assert coherence,
      // not a specific value (the test machine's OS preference is not ours to pin).
      assert.strictEqual(resolved, osResolved);
    });

    test('set() throws on anything outside system|light|dark', step(() => ({
      auto: thrownBy(() => omega.theme.set('auto')) !== null,
      missing: thrownBy(() => omega.theme.set(undefined)) !== null,
    })), ({ auto, missing }) => {
      assert.strictEqual(auto, true);
      assert.strictEqual(missing, true);
    });

    test('onChange fires once per effective change (deduped) and unsubscribes', step(() => {
      omega.theme.set('light');

      const calls = [];
      const unsub = omega.theme.onChange((payload) => calls.push(payload));

      omega.theme.set('dark');   // change → fires
      omega.theme.set('dark');   // no-op → silent
      omega.theme.set('light');  // change → fires

      unsub();
      omega.theme.set('dark');   // unsubscribed → silent

      return { calls };
    }), ({ calls }) => {
      assert.strictEqual(calls.length, 2);
      assert.deepStrictEqual(calls[0], { source: 'dark', resolved: 'dark' });
      assert.deepStrictEqual(calls[1], { source: 'light', resolved: 'light' });
    });

    test('desktop:theme:get / desktop:theme:set IPC handlers round-trip', step(async () => {
      const set = await omega.ipc.invoke('desktop:theme:set', { source: 'dark' });
      const got = await omega.ipc.invoke('desktop:theme:get');
      return { set, got };
    }), ({ set, got }) => {
      assert.deepStrictEqual(set, { source: 'dark', resolved: 'dark' });
      assert.deepStrictEqual(got, { source: 'dark', resolved: 'dark' });
    });

    test('desktop:theme:set rejects invalid sources', step(async () => {
      return (await thrownBy(() => omega.ipc.invoke('desktop:theme:set', { source: 'midnight' }))) !== null;
    }), (value) => assert.strictEqual(value, true));
  });
});
