// Renderer-layer suite: the `window.desktop` surface exposed by preload is shaped
// correctly, the renderer instance carries it as `omega.desktop`, and the storage
// proxy round-trips through IPC into the main store. Runs inside a hidden
// BrowserWindow; the frame is sent into the page as text: no closures.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('window.desktop surface + omega.desktop + storage proxy roundtrip', () => {
  inApp('renderer', ({ test, steps }) => {
    const step = steps();

    test('window.desktop is exposed and is an object', step(() => {
      return { type: typeof window.desktop, present: Boolean(window.desktop) };
    }), ({ type, present }) => {
      assert.strictEqual(type, 'object');
      assert.ok(present);
    });

    // The preload global keeps its name and its shape: everything that
    // crosses to the main process, under main's names
    test('window.desktop carries the bridge namespaces, unchanged', step(() => {
      return Object.keys(window.desktop).sort();
    }), (value) => assert.deepStrictEqual(value, ['analytics', 'autoUpdater', 'context', 'fontawesome', 'ipc', 'logger', 'remoteConfig', 'storage', 'theme', 'usage']));

    // The renderer instance puts the SAME object under `omega.desktop`;
    // `omega.storage` stays the client's page store, the app store is
    // `omega.desktop.storage`
    test('the renderer instance\'s omega.desktop IS the preload bridge', step(() => {
      return {
        desktopIsBridge: window.__omegaTestInstance.desktopIsBridge(),
        desktopKeys: window.__omegaTestInstance.desktopKeys(),
        bridgeKeys: Object.keys(window.desktop).sort(),
        storageIsPageStore: window.__omegaTestInstance.storageIsPageStore(),
      };
    }), ({ desktopIsBridge, desktopKeys, bridgeKeys, storageIsPageStore }) => {
      assert.strictEqual(desktopIsBridge, true);
      assert.deepStrictEqual(desktopKeys, bridgeKeys);
      assert.strictEqual(storageIsPageStore, true);
    });

    test('window.desktop.ipc has invoke / on / send', step(() => {
      return {
        invoke: typeof window.desktop.ipc.invoke,
        on: typeof window.desktop.ipc.on,
        send: typeof window.desktop.ipc.send,
      };
    }), ({ invoke, on, send }) => {
      assert.strictEqual(invoke, 'function');
      assert.strictEqual(on, 'function');
      assert.strictEqual(send, 'function');
    });

    // docs/desktop/ipc.md promises an unsubscribe fn from ipc.on, never ipcRenderer
    // (stripped to a useless object across the contextBridge).
    test('ipc.on returns an unsubscribe function (docs contract)', step(() => {
      const off = window.desktop.ipc.on('omega-test:noop-channel', () => {});
      const offType = typeof off;
      off(); // must not throw
      return offType;
    }), (value) => assert.strictEqual(value, 'function'));

    test('window.desktop.storage has get / set / delete / has / clear', step(() => {
      return {
        get: typeof window.desktop.storage.get,
        set: typeof window.desktop.storage.set,
        remove: typeof window.desktop.storage.delete,
        has: typeof window.desktop.storage.has,
        clear: typeof window.desktop.storage.clear,
      };
    }), ({ get, set, remove, has, clear }) => {
      assert.strictEqual(get, 'function');
      assert.strictEqual(set, 'function');
      assert.strictEqual(remove, 'function');
      assert.strictEqual(has, 'function');
      assert.strictEqual(clear, 'function');
    });

    test('window.desktop.logger has log / warn / error', step(() => {
      return {
        log: typeof window.desktop.logger.log,
        warn: typeof window.desktop.logger.warn,
        error: typeof window.desktop.logger.error,
      };
    }), ({ log, warn, error }) => {
      assert.strictEqual(log, 'function');
      assert.strictEqual(warn, 'function');
      assert.strictEqual(error, 'function');
    });

    test('window.desktop.autoUpdater has getStatus / checkNow / installNow', step(() => {
      return {
        getStatus: typeof window.desktop.autoUpdater.getStatus,
        checkNow: typeof window.desktop.autoUpdater.checkNow,
        installNow: typeof window.desktop.autoUpdater.installNow,
      };
    }), ({ getStatus, checkNow, installNow }) => {
      assert.strictEqual(getStatus, 'function');
      assert.strictEqual(checkNow, 'function');
      assert.strictEqual(installNow, 'function');
    });

    test('storage.set + storage.get round-trips through IPC', step(async () => {
      const key = '__omega_renderer_test_value';
      await window.desktop.storage.set(key, { hello: 'world', n: 42 });
      const value = await window.desktop.storage.get(key);
      await window.desktop.storage.delete(key);
      return value;
    }), (value) => assert.deepStrictEqual(value, { hello: 'world', n: 42 }));

    test('storage.has reports correctly', step(async () => {
      const key = '__omega_renderer_has_test';
      await window.desktop.storage.set(key, 'x');
      const yes = await window.desktop.storage.has(key);
      await window.desktop.storage.delete(key);
      const no = await window.desktop.storage.has(key);
      return { yes, no };
    }), ({ yes, no }) => {
      assert.strictEqual(yes, true);
      assert.strictEqual(no, false);
    });

    test('storage.delete removes the key', step(async () => {
      const key = '__omega_renderer_delete_test';
      await window.desktop.storage.set(key, 'gone');
      await window.desktop.storage.delete(key);
      const value = await window.desktop.storage.get(key, 'fallback');
      return value;
    }), (value) => assert.strictEqual(value, 'fallback'));

    test('autoUpdater.getStatus returns a status object', step(async () => {
      const status = await window.desktop.autoUpdater.getStatus();
      return { defined: status !== undefined, codeType: typeof status.code };
    }), ({ defined, codeType }) => {
      assert.strictEqual(defined, true);
      assert.strictEqual(codeType, 'string');
    });
  });
});
