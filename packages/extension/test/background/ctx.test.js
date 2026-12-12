// The background row's ctx inside the live service worker: waitFor polls a
// condition the worker flips, and a runtime skip reports its reason.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/extension/test');

describe('background ctx: waitFor and skip in the worker', () => {
  inApp('background', ({ test, waitFor }) => {
    test('case-170 ctx.waitFor resolves a condition that turns true on the worker', async () => {
      let ready = false;
      setTimeout(() => { ready = true; }, 50);
      const value = await waitFor(() => ready && 'ready', { timeout: 2000, interval: 10 });
      return { value, id: typeof chrome.runtime.id };
    }, ({ value, id }) => {
      assert.strictEqual(value, 'ready');
      assert.strictEqual(id, 'string');
    });

    test('case-170 ctx.skip(why) reports the case skipped with its reason', async (t) => {
      return t.skip('why');
    });
  });
});
