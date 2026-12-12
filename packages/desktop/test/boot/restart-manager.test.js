// Boot-layer test for lib/restart-manager: the split lib dir survives esbuild
// bundling into a real consumer bundle and bails cleanly as 'testing' in the
// consumer's real boot path. The frame is sent into the booted main process
// as text: no closures over module scope.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('restart-manager: bundled lib boots and bails cleanly', () => {
  inApp('boot', ({ test, omega, require }) => {
    test('restartManager wired, bailed as testing, nothing scheduled', async () => {
      const rm = omega.restartManager;
      const wired = Boolean(rm);
      const methods = {};
      for (const fn of ['register', 'unregister', 'ensureInstalled', 'ensureRunning', 'getStatus', 'shutdown']) {
        methods[fn] = typeof rm[fn];
      }

      const status = rm.getStatus();
      const { app } = require('electron');
      return {
        wired,
        methods,
        bailed: status.bailed,
        bailReason: status.bailReason,
        registerTimer: rm._registerTimer,
        quitWired: rm._quitWired,
        underUserData: status.root.startsWith(app.getPath('userData')),
      };
    }, ({ wired, methods, bailed, bailReason, registerTimer, quitWired, underUserData }) => {
      assert.strictEqual(wired, true);
      for (const [fn, type] of Object.entries(methods)) {
        assert.strictEqual(type, 'function', fn);
      }

      assert.strictEqual(bailed, true);
      assert.strictEqual(bailReason, 'testing');
      assert.strictEqual(registerTimer, null);
      assert.strictEqual(quitWired, false);

      // Isolated root under the testing userData, never the real appData root.
      assert.strictEqual(underUserData, true);
    });
  });
});
