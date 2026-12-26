// Main-process tests for lib/ipc.js: handler registry, invoke roundtrip,
// listener subscribe/unsubscribe, broadcast safety, error propagation.
//
// We test the main-side surface directly. Renderer-side wiring (preload contextBridge,
// ipcRenderer.invoke) is exercised by test/renderer/round-trip.test.js.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

const TEST_CHANNEL = 'desktop:test:echo';
const TEST_LISTEN  = 'desktop:test:event';

describe('ipc (main)', () => {
  inApp('main', ({ test, after, steps, thrownBy, waitFor, omega }) => {
    const step = steps();
    after(() => {
      // Always tear down the test channels so suites don't bleed into each other.
      if (omega.ipc.hasHandler(TEST_CHANNEL)) {
        omega.ipc.unhandle(TEST_CHANNEL);
      }
    });

    test('initialized after boot', step(() => {
      return omega.ipc._initialized;
    }), (value) => assert.strictEqual(value, true));

    test('storage handlers are registered on the ipc bus', step(() => ({
      get: omega.ipc.hasHandler('desktop:storage:get'),
      set: omega.ipc.hasHandler('desktop:storage:set'),
      remove: omega.ipc.hasHandler('desktop:storage:delete'),
      has: omega.ipc.hasHandler('desktop:storage:has'),
      clear: omega.ipc.hasHandler('desktop:storage:clear'),
    })), ({ get, set, remove, has, clear }) => {
      assert.strictEqual(get, true);
      assert.strictEqual(set, true);
      assert.strictEqual(remove, true);
      assert.strictEqual(has, true);
      assert.strictEqual(clear, true);
    });

    test('handle + invoke round-trip', step(async () => {
      omega.ipc.handle(TEST_CHANNEL, (payload) => {
        return { echoed: payload.value };
      });
      const result = await omega.ipc.invoke(TEST_CHANNEL, { value: 42 });
      return result;
    }), (value) => assert.deepStrictEqual(value, { echoed: 42 }));

    test('handle throws on duplicate registration', step(() => {
      // The previous test left TEST_CHANNEL registered.
      return thrownBy(() => omega.ipc.handle(TEST_CHANNEL, () => 'dup'));
    }), (message) => assert.match(message, /already has a handler/));

    test('unhandle removes the handler', step(() => {
      omega.ipc.unhandle(TEST_CHANNEL);
      return omega.ipc.hasHandler(TEST_CHANNEL);
    }), (value) => assert.strictEqual(value, false));

    test('invoke without a handler rejects', step(async () => {
      const message = await thrownBy(() => omega.ipc.invoke(TEST_CHANNEL, {}));
      return { rejected: message !== null, message };
    }), ({ rejected, message }) => {
      assert.strictEqual(rejected, true);
      assert.match(message, /no handler registered/);
    });

    test('handler errors propagate through invoke', step(async () => {
      omega.ipc.handle(TEST_CHANNEL, () => {
        throw new Error('boom');
      });
      const message = await thrownBy(() => omega.ipc.invoke(TEST_CHANNEL, {}));
      omega.ipc.unhandle(TEST_CHANNEL);
      return { rejected: message !== null, message };
    }), ({ rejected, message }) => {
      assert.strictEqual(rejected, true);
      assert.strictEqual(message, 'boom');
    });

    test('on registers a listener and returns an unsubscribe fn', step(() => {
      const fn = () => {};
      const off = omega.ipc.on(TEST_LISTEN, fn);
      const subscribed = omega.ipc.listenerCount(TEST_LISTEN);
      off();
      return { subscribed, unsubscribed: omega.ipc.listenerCount(TEST_LISTEN) };
    }), ({ subscribed, unsubscribed }) => {
      assert.strictEqual(subscribed, 1);
      assert.strictEqual(unsubscribed, 0);
    });

    test('multiple listeners on the same channel', step(() => {
      const a = () => {};
      const b = () => {};
      const offA = omega.ipc.on(TEST_LISTEN, a);
      const offB = omega.ipc.on(TEST_LISTEN, b);
      const both = omega.ipc.listenerCount(TEST_LISTEN);
      offA();
      const afterA = omega.ipc.listenerCount(TEST_LISTEN);
      offB();
      return { both, afterA, afterB: omega.ipc.listenerCount(TEST_LISTEN) };
    }), ({ both, afterA, afterB }) => {
      assert.strictEqual(both, 2);
      assert.strictEqual(afterA, 1);
      assert.strictEqual(afterB, 0);
    });

    test('broadcast with no windows is a safe no-op', step(() => {
      // Test harness runs with skipWindowCreation: true, so no BrowserWindows exist.
      // This must not throw.
      omega.ipc.broadcast('desktop:test:broadcast', { hello: 'world' });
    }));

    test('a page in a view hears every broadcast from addPage until it is closed, and one never added hears none', async () => {
      const { WebContentsView } = require('electron');
      const channel = 'desktop:test:broadcast';
      const views = [];   // held, since a view that is collected takes its page along
      const pageInView = async () => {
        const view = new WebContentsView({ webPreferences: { nodeIntegration: true, contextIsolation: false } });
        views.push(view);
        const { webContents } = view;
        await webContents.loadURL('data:text/html,<p>a page in a view</p>');
        await webContents.executeJavaScript(`
          window.heard = [];
          require('electron').ipcRenderer.on('${channel}', (event, payload) => { window.heard.push(payload); });
          null
        `);
        return webContents;
      };
      const heardBy = (page) => page.executeJavaScript('window.heard');
      const [closed, open, never] = [await pageInView(), await pageInView(), await pageInView()];

      // The closed one first, so a send that trips over it would never reach the open one
      omega.ipc.addPage(closed);
      omega.ipc.addPage(open);
      omega.ipc.broadcast(channel, 'both are open');
      const whileOpen = await waitFor(async () => (await heardBy(closed)).length > 0 && heardBy(closed));
      closed.close();
      await waitFor(() => closed.isDestroyed());
      omega.ipc.broadcast(channel, 'one is closed');
      await waitFor(async () => (await heardBy(open)).length > 1);

      const heard = { closed: whileOpen, open: await heardBy(open), never: await heardBy(never) };
      views.slice(1).forEach((view) => view.webContents.close());
      return heard;
    }, (heard) => assert.deepStrictEqual(heard, {
      closed: ['both are open'], open: ['both are open', 'one is closed'], never: [],
    }));

    test('send to a destroyed/null webContents is a safe no-op', step(() => {
      omega.ipc.send(null, 'desktop:test:send', {});
      omega.ipc.send({ isDestroyed: () => true }, 'desktop:test:send', {});
    }));

    test('storage.set triggers ipc broadcast (no throw with zero renderers)', step(() => {
      // storage._broadcast routes through ipc.broadcast: confirm it runs cleanly here.
      omega.storage.set('ipc-broadcast-probe', 1);
      const stored = omega.storage.get('ipc-broadcast-probe');
      omega.storage.delete('ipc-broadcast-probe');
      return stored;
    }), (value) => assert.strictEqual(value, 1));

    test('handle rejects non-string channel', step(() => ({
      empty: thrownBy(() => omega.ipc.handle('', () => {})),
      nullChannel: thrownBy(() => omega.ipc.handle(null, () => {})),
    })), ({ empty, nullChannel }) => {
      assert.match(empty, /non-empty string/);
      assert.match(nullChannel, /non-empty string/);
    });

    test('handle rejects non-function handler', step(() => {
      return thrownBy(() => omega.ipc.handle('desktop:test:bad', null));
    }), (message) => assert.match(message, /handler must be a function/));
  });
});
