// Main-process tests for the global raw-BrowserWindow test stealth:
// utils/stealth-window.js applied by main.js's `browser-window-created` hook
// (registered during omega.initialize() step 1a-ii; this harness IS Testing
// mode, so the hook is live).
//
// Named windows created through lib/window-manager have their own stealth path
// (_surface, covered by manager.test.js); THESE tests prove windows
// that never touch window-manager can't flash or steal focus during a test run.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('stealth-window: raw BrowserWindow stealth (main)', () => {
  inApp('main', ({ test, steps }) => {
    const step = steps();
    let win;

    test('raw BrowserWindow is stealthed at creation (opacity 0, before any show)', step((t) => {
      if (process.platform === 'linux') {
        return t.skip('setOpacity is unsupported on Linux (getOpacity always returns 1)');
      }
      const { BrowserWindow } = require('electron');
      win = new BrowserWindow({ show: false, width: 120, height: 80 });
      return win.getOpacity();
    }), (value) => assert.strictEqual(value, 0));

    test('show() routes to showInactive: visible, never focused, still invisible', step((t) => {
      if (process.platform === 'linux') {
        return t.skip('setOpacity is unsupported on Linux');
      }
      win.show(); // raw consumers call show(): the stealth patch keeps it inactive
      return { visible: win.isVisible(), focused: win.isFocused(), opacity: win.getOpacity() };
    }), ({ visible, focused, opacity }) => {
      assert.strictEqual(visible, true);
      assert.strictEqual(focused, false);
      assert.strictEqual(opacity, 0);
    });

    test('focus() is a no-op', step((t) => {
      if (process.platform === 'linux') {
        return t.skip('setOpacity is unsupported on Linux');
      }
      win.focus();
      const focused = win.isFocused();
      win.destroy();
      return focused;
    }), (value) => assert.strictEqual(value, false));
  });

  // An app of its own: the hook reads the process, which this case tells to show for good.
  inApp('main', ({ test }) => {
    test('OMEGA_TEST_SHOW=1 opts out: raw windows are NOT stealthed at creation', (t) => {
      if (process.platform === 'linux') {
        return t.skip('setOpacity is unsupported on Linux');
      }
      const { BrowserWindow } = require('electron');
      const { applyEnv } = require('../../../dist/vendor/devkit/test/with-env.js');
      applyEnv({ OMEGA_TEST_SHOW: '1' });
      // Never shown: opacity alone proves the hook skipped it, without any
      // risk of activating the test process mid-run.
      const shown = new BrowserWindow({ show: false, width: 120, height: 80 });
      const opacity = shown.getOpacity();
      shown.destroy();
      return opacity;
    }, (value) => assert.strictEqual(value, 1));
  });
});
