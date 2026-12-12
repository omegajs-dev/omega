// Background-layer test for chrome.storage.local round-trip. This exercises
// the storage-permission grant (which has to be declared in the harness
// manifest) and the actual SW-side storage API that extension consumers use.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/extension/test');

describe('background SW: chrome.storage.local round-trip', () => {
  inApp('background', ({ test, steps }) => {
    const step = steps();

    test('set returns without throwing', step(async () => {
      await chrome.storage.local.set({ bxmTestKey: 'hello' });
    }));

    test('get returns the just-set value', step(async () => {
      const out = await chrome.storage.local.get('bxmTestKey');
      return out.bxmTestKey;
    }), (value) => assert.strictEqual(value, 'hello'));

    test('remove clears the key', step(async () => {
      await chrome.storage.local.remove('bxmTestKey');
      const out = await chrome.storage.local.get('bxmTestKey');
      return { keys: Object.keys(out) };
    }), ({ keys }) => assert.deepStrictEqual(keys, []));

    test('multiple keys round-trip together', step(async () => {
      await chrome.storage.local.set({ k1: 1, k2: 'two', k3: [1, 2, 3] });
      try {
        const out = await chrome.storage.local.get(['k1', 'k2', 'k3']);
        return out;
      } finally {
        await chrome.storage.local.clear();
      }
    }), (out) => {
      assert.strictEqual(out.k1, 1);
      assert.strictEqual(out.k2, 'two');
      assert.deepStrictEqual(out.k3, [1, 2, 3]);
    });
  });
});
