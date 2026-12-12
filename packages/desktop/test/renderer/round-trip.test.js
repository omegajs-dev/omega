// Renderer-layer round-trip tests. The window-desktop-surface suite checks the SHAPE
// of `window.desktop.*`; this suite checks the BEHAVIOR: calls from a real renderer
// process land in main, get processed, and the response or side-effect comes back.

// The frame is sent into the page as text: no closures, no require. The main harness
// registers test-only IPC channels (desktop:__test:echo, desktop:__test:read-last-log).

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('renderer ⇄ main round-trip', () => {
  inApp('renderer', ({ test, steps, thrownBy }) => {
    const step = steps();

    test('window.desktop.ipc.invoke: renderer → main → response', step(async () => {
      // Main registered the desktop:__test:echo channel: call it via the bridged ipc.
      const result = await window.desktop.ipc.invoke('desktop:__test:echo', { hello: 'from-renderer', n: 7 });
      return { result };
    }), ({ result }) => {
      assert.notStrictEqual(result, undefined);
      assert.deepStrictEqual(result.echoed, { hello: 'from-renderer', n: 7 });
      assert.strictEqual(typeof result.ts, 'number');
    });

    test('window.desktop.ipc.invoke: unhandled channel rejects', step(async () => {
      return (await thrownBy(() => window.desktop.ipc.invoke('desktop:__test:does-not-exist'))) !== null;
    }), (value) => assert.strictEqual(value, true));

    test('window.desktop.logger.log forwards to main where it can be read back', step(async () => {
      const marker = `__omega_test_log_${Date.now()}_${Math.random()}`;
      window.desktop.logger.log(marker, { extra: 'payload' });
      // Give main a moment to receive (IPC send is async, no callback).
      await new Promise((r) => setTimeout(r, 50));
      const last = await window.desktop.ipc.invoke('desktop:__test:read-last-log');
      // The forwarded payload shape is `{ scope, level, args }`: look for the marker
      // in it without tying to the exact shape, since the forwarder serializes via JSON.
      return { defined: last !== undefined, carriesMarker: JSON.stringify(last).includes(marker) };
    }), ({ defined, carriesMarker }) => {
      assert.strictEqual(defined, true);
      assert.ok(carriesMarker);
    });

    test('window.desktop.logger.warn also forwards', step(async () => {
      const marker = `__omega_test_warn_${Date.now()}_${Math.random()}`;
      window.desktop.logger.warn(marker);
      await new Promise((r) => setTimeout(r, 50));
      const last = await window.desktop.ipc.invoke('desktop:__test:read-last-log');
      return JSON.stringify(last).includes(marker);
    }), (value) => assert.ok(value));

    test('window.desktop.storage.set → window.desktop.storage.onChange fires across IPC', step(async () => {
      // Subscribe FIRST so we don't miss the broadcast.
      const key = `__omega_renderer_change_${Date.now()}`;
      let received = null;
      const off = window.desktop.storage.onChange(key, (payload) => { received = payload; });
      try {
        await window.desktop.storage.set(key, { changed: true });
        // Allow the broadcast to round-trip back.
        for (let i = 0; i < 20 && !received; i++) {
          await new Promise((r) => setTimeout(r, 50));
        }
        return { received, key };
      } finally {
        off?.();
        await window.desktop.storage.delete(key);
      }
    }), ({ received, key }) => {
      assert.notStrictEqual(received, undefined);
      assert.strictEqual(received.key, key);
    });

    test('window.desktop.autoUpdater.getStatus round-trips main state', step(async () => {
      const status = await window.desktop.autoUpdater.getStatus();
      return { defined: status !== undefined, code: status.code };
    }), ({ defined, code }) => {
      assert.strictEqual(defined, true);
      const states = ['idle', 'checking', 'available', 'downloading', 'downloaded', 'not-available', 'error'];
      assert.ok(states.includes(code), `expected ${JSON.stringify(states)} to include ${JSON.stringify(code)}`);
    });

    // Status broadcasts from main are best-effort: outside dev-simulation mode the
    // auto-updater may not transition during the test window, so this checks the
    // subscription API alone; main-layer auto-updater.test.js runs the flow.
    test('window.desktop.autoUpdater.onStatus subscribes (returns unsub fn)', step(() => {
      const off = window.desktop.autoUpdater.onStatus(() => {});
      const offType = typeof off;
      off();
      return offType;
    }), (value) => assert.strictEqual(value, 'function'));
  });
});
