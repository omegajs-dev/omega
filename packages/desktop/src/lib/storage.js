// Storage: unified KV store, sync in main (electron-store), async in a renderer (over IPC
// to main). Keys take dot-notation ('window.main.bounds') natively. The API and where the
// file lives: docs/desktop/storage.md.

const LoggerLite = require('./logger-lite.js');
const ipc = require('./ipc.js');

const logger = new LoggerLite('storage');

const storage = {
  _initialized: false,
  _omega:       null,
  _store:       null,
  _changeSubs:  {}, // key -> Set<fn>
  _ipcRegistered: false,

  async initialize(omega) {
    if (storage._initialized) {
      return;
    }

    storage._omega = omega;

    let ElectronStore;
    try {
      // electron-store is ESM-only, and the STATIC specifier is what matters: the bundler
      // inlines it INTO main.bundle.js, so packaged consumers need nothing installed;
      // unbundled (the framework's own harness), Node resolves it from the package's
      // node_modules. Pinned by test/boot/storage-bundled.test.js.
      const mod = await import('electron-store');
      ElectronStore = mod.default || mod;
    } catch (e) {
      logger.warn(`electron-store not available — storage running as no-op. (${e.message})`);
      storage._initialized = true;
      return;
    }
    const electron = require('electron');

    // Build the store. Filename is `omega-storage.json` (electron-store appends .json).
    // Production name is read from electron's app.name (set automatically from package.productName).
    const projectName = omega.config.app?.productName || electron.app.getName();

    storage._store = new ElectronStore({
      name: 'omega-storage',
      // electron-store handles the cwd; no need to override unless we want a custom path.
    });

    logger.log(`initialize — file=${storage._store.path} (project=${projectName})`);

    // Register main-side IPC handlers so the renderer proxy works.
    storage._registerIpc();

    storage._initialized = true;
  },

  _registerIpc() {
    if (storage._ipcRegistered) {
      return;
    }

    if (!ipc._initialized) {
      // ipc is initialized before storage in the boot sequence; if we're here, ipc is unavailable
      // (e.g. running outside electron). Skip silently — main-side API still works.
      return;
    }

    ipc.handle('desktop:storage:get',    ({ key, def }) => storage.get(key, def));
    ipc.handle('desktop:storage:set',    ({ key, val }) => { storage.set(key, val); return true; });
    ipc.handle('desktop:storage:delete', ({ key })      => { storage.delete(key); return true; });
    ipc.handle('desktop:storage:has',    ({ key })      => storage.has(key));
    ipc.handle('desktop:storage:clear',  ()             => { storage.clear(); return true; });

    storage._ipcRegistered = true;
  },

  // Main-side public API
  get(key, defaultValue) {
    if (!storage._store) {
      return defaultValue;
    }
    const value = storage._store.get(key);
    return value === undefined ? defaultValue : value;
  },

  set(key, value) {
    if (!storage._store) {
      return;
    }
    const previous = storage._store.get(key);
    storage._store.set(key, value);

    // Notify subscribers
    const subs = storage._changeSubs[key];
    if (subs) {
      subs.forEach((fn) => {
        try {
          fn(value, previous);
        } catch (e) {
          logger.error('onChange subscriber threw:', e);
        }
      });
    }

    // Broadcast change to all renderers so renderer caches can invalidate.
    storage._broadcast(key, value, previous);
  },

  delete(key) {
    if (!storage._store) {
      return;
    }
    const previous = storage._store.get(key);
    storage._store.delete(key);

    const subs = storage._changeSubs[key];
    if (subs) {
      subs.forEach((fn) => {
        try {
          fn(undefined, previous);
        } catch (e) {
          logger.error('onChange subscriber threw:', e);
        }
      });
    }

    storage._broadcast(key, undefined, previous);
  },

  has(key) {
    if (!storage._store) {
      return false;
    }
    return storage._store.has(key);
  },

  clear() {
    if (!storage._store) {
      return;
    }
    storage._store.clear();
    storage._broadcast('*', undefined, undefined);
  },

  // Subscribe to changes for a specific key. Returns an unsubscribe function.
  onChange(key, fn) {
    if (!storage._changeSubs[key]) {
      storage._changeSubs[key] = new Set();
    }
    storage._changeSubs[key].add(fn);

    return () => {
      const set = storage._changeSubs[key];
      if (set) {
        set.delete(fn);
        if (set.size === 0) {
          delete storage._changeSubs[key];
        }
      }
    };
  },

  _broadcast(key, value, previous) {
    if (!ipc._initialized) return;
    ipc.broadcast('desktop:storage:change', { key, value, previous });
  },

  // Expose the on-disk path (handy for debugging)
  getPath() {
    return storage._store?.path || null;
  },
};

module.exports = storage;
