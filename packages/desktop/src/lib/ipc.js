// IPC: typed channel bus for main ↔ renderer communication. The API on both sides:
// docs/desktop/ipc.md.
//
// Framework channels are prefixed `desktop:`, the test harness's `desktop:__test:`; a
// consumer's own go under any other namespace.

const LoggerLite = require('./logger-lite.js');

const logger = new LoggerLite('ipc');

const ipc = {
  _initialized: false,
  _omega:       null,
  _handlers:    {}, // channel -> handler fn
  _listeners:   {}, // channel -> Set<fn>
  _pages:       new Set(), // the webContents of each page in a view that joined
  _ipcMain:     null,
  _electron:    null,

  initialize(omega) {
    if (ipc._initialized) {
      return;
    }

    ipc._omega = omega;
    ipc._electron = require('electron');
    ipc._ipcMain = ipc._electron.ipcMain;
    // No ipcMain in renderer/preload — those contexts use ipcRenderer instead.
    // We're a main-side bus; bail in non-main contexts.
    if (!ipc._ipcMain) {
      logger.warn('ipc: ipcMain not available — running in test/no-op mode (renderer or non-Electron context)');
      ipc._initialized = true;
      return;
    }

    if (!ipc._ipcMain) {
      logger.warn('ipcMain not available — ipc running in no-op mode.');
      ipc._initialized = true;
      return;
    }

    logger.log('initialize');
    ipc._initialized = true;
  },

  // Register a request/response handler. Throws on duplicate registration.
  handle(channel, handler) {
    if (typeof channel !== 'string' || !channel) {
      throw new Error('ipc.handle: channel must be a non-empty string');
    }
    if (typeof handler !== 'function') {
      throw new Error('ipc.handle: handler must be a function');
    }
    if (ipc._handlers[channel]) {
      throw new Error(`ipc.handle: channel "${channel}" already has a handler. Call ipc.unhandle() first.`);
    }

    ipc._handlers[channel] = handler;

    if (ipc._ipcMain) {
      ipc._ipcMain.handle(channel, async (evt, payload) => {
        try {
          return await handler(payload, evt);
        } catch (e) {
          logger.error(`handler for "${channel}" threw:`, e);
          throw e; // propagate to renderer's invoke() promise
        }
      });
    }
  },

  unhandle(channel) {
    delete ipc._handlers[channel];
    if (ipc._ipcMain) {
      ipc._ipcMain.removeHandler(channel);
    }
  },

  // Main-side direct invoke — calls the locally registered handler without going through electron's IPC.
  // Used by other libs and by tests; the renderer goes through ipcRenderer.invoke.
  async invoke(channel, payload) {
    const handler = ipc._handlers[channel];
    if (!handler) {
      throw new Error(`ipc.invoke: no handler registered for "${channel}"`);
    }
    return handler(payload, null);
  },

  // Subscribe to one-way messages from renderers (renderer → main, no response).
  on(channel, fn) {
    if (!ipc._listeners[channel]) {
      ipc._listeners[channel] = new Set();
      if (ipc._ipcMain) {
        ipc._ipcMain.on(channel, (evt, payload) => {
          const set = ipc._listeners[channel];
          if (!set) return;
          set.forEach((sub) => {
            try {
              sub(payload, evt);
            } catch (e) {
              logger.error(`listener for "${channel}" threw:`, e);
            }
          });
        });
      }
    }
    ipc._listeners[channel].add(fn);

    return () => ipc.off(channel, fn);
  },

  off(channel, fn) {
    const set = ipc._listeners[channel];
    if (!set) return;
    set.delete(fn);
    if (set.size === 0) {
      delete ipc._listeners[channel];
      if (ipc._ipcMain) {
        ipc._ipcMain.removeAllListeners(channel);
      }
    }
  },

  // A page in a view hears what every window hears from here on, until it is closed.
  // Electron's list of windows never names one.
  addPage(webContents) {
    ipc._pages.add(webContents);
    webContents.once('destroyed', () => ipc._pages.delete(webContents));
  },

  // Broadcast to every BrowserWindow's webContents and every page added, or to those
  // `isFor({ webContents })` answers true for.
  broadcast(channel, payload, isFor = () => true) {
    if (!ipc._electron) return;
    const { BrowserWindow } = ipc._electron;
    if (!BrowserWindow) return;

    const windows = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
    const pages = Array.from(ipc._pages, (webContents) => ({ webContents }));

    [...windows, ...pages].forEach((listener) => {
      try {
        if (isFor(listener)) listener.webContents.send(channel, payload);
      } catch (e) {
        // closing: ignore
      }
    });
  },

  // Send to a specific renderer's webContents.
  send(webContents, channel, payload) {
    if (!webContents || webContents.isDestroyed()) return;
    webContents.send(channel, payload);
  },

  // Test/inspection helpers
  hasHandler(channel) {
    return Boolean(ipc._handlers[channel]);
  },

  listenerCount(channel) {
    return ipc._listeners[channel]?.size || 0;
  },
};

module.exports = ipc;
