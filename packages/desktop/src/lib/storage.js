// Storage: unified KV store, sync in main (electron-store), async in a renderer (over IPC
// to main). Keys take dot-notation ('window.main.bounds') natively. The API and where the
// file lives: docs/desktop/storage.md.

const { SAVED_KEY } = require('@omega.js/account/saved-account');
const { SIGN_IN_KEY } = require('@omega.js/client/modules/sign-in.js');
const LoggerLite = require('./logger-lite.js');
const ipc = require('./ipc.js');
const { refuseForeign, tellOwnPages } = require('./_own-page.js');

const logger = new LoggerLite('storage');

// What stands in a part of the store while a key is asked about: every step into it stays on it
const MARK = new Proxy({}, { get: () => MARK });

/**
 * electron-store, able to say where a key leads. Its own get() walks the key, so no spelling
 * (`\auth`, `auth[0]`) is read here in another way than when the value itself is asked for.
 * @param {Function} ElectronStore - the class, which is loaded at the start
 * @returns {Function} the class with `leadsInto(key, names)`: whether a key ends in one of these parts
 */
function askable(ElectronStore) {
  return class extends ElectronStore {
    // What get() walks in place of the file, while a key is asked about
    _standIn = null;

    // Read by the constructor of the class itself too, before the field is there
    get store() {
      return this._standIn ?? super.store;
    }

    set store(value) {
      super.store = value;
    }

    leadsInto(key, names) {
      this._standIn = Object.fromEntries(names.map((name) => [name, MARK]));

      try {
        return this.get(key) === MARK;
      } finally {
        this._standIn = null;
      }
    }
  };
}

// What main keeps for itself: the copy of the person signed in (lib/auth.js), and the one-time
// value that makes the app take the answer of a sign-in (lib/_sign-in.js). No page can read,
// change or hear of either: the app's own and the website's reach the rest of this store, and
// a page of another site nothing of it.
const MAINS_OWN = [SAVED_KEY, SIGN_IN_KEY];

// Whether a key leads to one of them
function isMainsOwn(key) {
  // One that is no text does: the store answers it with everything it holds, and takes an
  // object as many keys at once
  return typeof key !== 'string' || storage._store.leadsInto(key, MAINS_OWN);
}

// The key a page changes, or a throw that says why it may not
function changeable(key) {
  if (isMainsOwn(key)) {
    throw new Error(`storage: ${JSON.stringify(key)} is not a key a window can change`);
  }
  return key;
}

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
      ElectronStore = askable(mod.default || mod);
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

    const serve = (verb, answer) => ipc.handle(`desktop:storage:${verb}`, (payload, event) => {
      refuseForeign(storage._omega, event, 'use the store');
      return answer(payload);
    });

    serve('get',    ({ key, def }) => (isMainsOwn(key) ? def : storage.get(key, def)));
    serve('set',    ({ key, val }) => { storage.set(changeable(key), val); return true; });
    serve('delete', ({ key })      => { storage.delete(changeable(key)); return true; });
    serve('has',    ({ key })      => !isMainsOwn(key) && storage.has(key));
    serve('clear',  ()             => { storage._clearForWindow(); return true; });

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

    // Tell the renderers of the change so their caches can invalidate.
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

  // A window's clear() leaves what main keeps for itself. One write, so it is never gone.
  _clearForWindow() {
    const kept = MAINS_OWN.filter((key) => storage._store.has(key)).map((key) => [key, storage._store.get(key)]);

    storage._store.store = Object.fromEntries(kept);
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
    if (!ipc._initialized || isMainsOwn(key)) return;
    tellOwnPages(storage._omega, 'desktop:storage:change', { key, value, previous });
  },

  // Expose the on-disk path (handy for debugging)
  getPath() {
    return storage._store?.path || null;
  },
};

module.exports = storage;
