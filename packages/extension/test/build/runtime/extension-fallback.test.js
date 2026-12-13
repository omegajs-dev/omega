// Build-layer test for lib/extension.js: verifies the safe-fallback behavior.
// When `chrome` / `window` / `browser` globals are absent (Node context), the
// module's per-API try/catch blocks must swallow the ReferenceError and leave
// every API property set to null. This is how the same module imports cleanly
// in background SW, content scripts, AND build-time Node tooling.

const path = require('path');

const MODULE = path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'extension.js');
const ext = require(MODULE);
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/extension/test');

describe('lib/extension: safe-fallback in Node context', () => {
  test('module exports an object', () => {
    assert.strictEqual(typeof ext, 'object');
    assert.notStrictEqual(ext, null);
  });

  test('common API slots are null when no chrome global is present', () => {
    assert.strictEqual(ext.runtime, null);
    assert.strictEqual(ext.storage, null);
    assert.strictEqual(ext.tabs, null);
    assert.strictEqual(ext.action, null);
  });

  test('requiring the module did not throw (smoke)', () => {
    // The fact that we reached this test means require() didn't throw:
    // record an explicit pass so the suite output documents the property.
    assert.strictEqual(true, true);
  });

  // The chrome probe wins over the window[api] one: in any DOM context
  // window.history (the page's History object) must never shadow
  // chrome.history when the extension holds the permission.
  test('chrome API wins over a window global of the same name (history shadow)', () => {
    const modPath = require.resolve(MODULE);
    const chromeHistory = { search: () => [] };
    global.chrome = { history: chromeHistory };
    global.window = { history: { back: () => {} } }; // DOM History imposter
    delete require.cache[modPath];
    try {
      const fresh = require(modPath);
      assert.strictEqual(fresh.history, chromeHistory);
    } finally {
      delete global.chrome;
      delete global.window;
      delete require.cache[modPath]; // next require re-resolves in a clean Node context
    }
  });

  // The browser.extension fallback lands on the named slot, never on a
  // literal `.api` property.
  test('browser.extension fallback lands on the named API slot (typo pin)', () => {
    const modPath = require.resolve(MODULE);
    const extTabs = { query: () => [] };
    global.browser = { extension: { tabs: extTabs } };
    delete require.cache[modPath];
    try {
      const fresh = require(modPath);
      assert.strictEqual(fresh.tabs, extTabs);
      assert.strictEqual(fresh.api, undefined); // the junk `.api` property must not exist
    } finally {
      delete global.browser;
      delete require.cache[modPath];
    }
  });
});
