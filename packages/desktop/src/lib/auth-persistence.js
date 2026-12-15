// Auth Persistence: pluggable MAIN-process storage for the Firebase auth session. Main is
// a Node context, where Firebase is in-memory only: without this a restart signs main out,
// and main then signs out every renderer. The built-in strategies, the strategy interface
// and how to register one: docs/desktop/auth.md § Session persistence (main).
//
// The firebase adapter mirrors firebase's own getReactNativePersistence(): the internal
// Persistence surface (_set/_get/_remove) over an AsyncStorage-shaped backend, here the
// active strategy.

const LoggerLite = require('./logger-lite.js');
const { writeJson } = require('@omega.js/devkit/write-json');

const logger = new LoggerLite('auth-persistence');

const FILE_NAME = 'omega-auth-session.json';

// ── safeStorage strategy ─────────────────────────────────────────────────────
// One JSON file mapping firebase persistence keys → base64(safeStorage ciphertext).
// Reads go through fs.promises, writes through devkit's writeJson; a corrupt file or failed decrypt degrades to
// "no session" (warn + start signed out) — never a boot crash.
const safeStorageStrategy = {
  name: 'safeStorage',

  _filePath() {
    const { app } = require('electron');
    const path = require('path');
    return path.join(app.getPath('userData'), FILE_NAME);
  },

  async _readMap() {
    const fs = require('fs').promises;
    try {
      return JSON.parse(await fs.readFile(safeStorageStrategy._filePath(), 'utf8')) || {};
    } catch (e) {
      if (e.code !== 'ENOENT') logger.warn('session file unreadable — starting empty:', e.message);
      return {};
    }
  },

  async _writeMap(map) {
    writeJson(safeStorageStrategy._filePath(), map);
  },

  async available() {
    const { app, safeStorage } = require('electron');
    await app.whenReady(); // safeStorage needs the ready app (keychain access)
    return !!safeStorage?.isEncryptionAvailable?.();
  },

  async setItem(key, str) {
    const { safeStorage } = require('electron');
    const map = await safeStorageStrategy._readMap();
    map[key] = safeStorage.encryptString(str).toString('base64');
    await safeStorageStrategy._writeMap(map);
  },

  async getItem(key) {
    const { safeStorage } = require('electron');
    const map = await safeStorageStrategy._readMap();
    const b64 = map[key];
    if (!b64) return null;
    try {
      return safeStorage.decryptString(Buffer.from(b64, 'base64'));
    } catch (e) {
      logger.warn(`decrypt failed for "${key}" (keychain changed?) — treating as signed out:`, e.message);
      return null;
    }
  },

  async removeItem(key) {
    const map = await safeStorageStrategy._readMap();
    if (!(key in map)) return;
    delete map[key];
    await safeStorageStrategy._writeMap(map);
  },
};

// ── 'none' strategy — explicit in-memory opt-out ─────────────────────────────
const noneStrategy = {
  name: 'none',
  async available() { return false; },
  async setItem() {},
  async getItem() { return null; },
  async removeItem() {},
};

// Is this process a TEST RUN? Each test lane spawns its child with
// `OMEGA_ENVIRONMENT=testing` and the baked word never writes over it, so a booted
// production artifact answers right too.
function isTestRun(omega) {
  return !!omega?.isTesting?.();
}

const authPersistence = {
  _initialized: false,
  _omega:       null,
  _strategies: {
    safeStorage: safeStorageStrategy,
    none:        noneStrategy,
  },
  _active: null,   // the strategy resolve() settled on (null until resolved)

  // Lib-shape conformance — the real work happens in resolve(), called by the
  // @omega.js/client bridge at auth boot (it needs the async availability check).
  initialize(omega) {
    if (authPersistence._initialized) {
      return;
    }
    authPersistence._omega = omega;
    authPersistence._initialized = true;
  },

  // Consumers add custom strategies before omega.initialize().
  register(name, strategy) {
    if (!name || typeof strategy?.getItem !== 'function') {
      throw new Error('auth-persistence.register: strategy must implement getItem/setItem/removeItem/available');
    }
    authPersistence._strategies[name] = { ...strategy, name };
  },

  // Pick + availability-check the configured strategy. Returns the active strategy
  // or null (→ caller falls back to firebase's in-memory default).
  async resolve(omega) {
    // A TEST RUN is `none`, whatever the config says: the boot layer boots the brand's
    // REAL config, and an unsigned Electron binary asking macOS for a keychain item
    // parks the whole run behind a SecurityAgent prompt.
    if (isTestRun(omega)) {
      logger.log('auth persistence: none (test mode)');
      authPersistence._active = null;
      return null;
    }

    const wanted = omega.config?.omega?.authPersistence || 'safeStorage';
    const strategy = authPersistence._strategies[wanted];

    if (!strategy) {
      logger.warn(`unknown authPersistence strategy "${wanted}" — session will not persist.`);
      authPersistence._active = null;
      return null;
    }

    try {
      if (await strategy.available()) {
        authPersistence._active = strategy;
        logger.log(`strategy "${strategy.name}" active.`);
        return strategy;
      }
      if (strategy.name !== 'none') {
        logger.warn(`strategy "${strategy.name}" unavailable on this system — session will not persist.`);
      }
    } catch (e) {
      logger.warn(`strategy "${strategy.name}" availability check threw — session will not persist:`, e.message);
    }

    authPersistence._active = null;
    return null;
  },

  getActive() {
    return authPersistence._active;
  },

  // Build the firebase-auth Persistence class over a strategy — the exact shape
  // firebase's getReactNativePersistence() returns for AsyncStorage backends.
  buildFirebasePersistence(strategy) {
    return class EmMainPersistence {
      static get type() { return 'LOCAL'; }

      constructor() {
        this.type = 'LOCAL';
      }

      async _isAvailable() {
        try { return await strategy.available(); }
        catch (e) { return false; }
      }

      async _set(key, value) {
        await strategy.setItem(key, JSON.stringify(value));
      }

      async _get(key) {
        const json = await strategy.getItem(key);
        return json ? JSON.parse(json) : null;
      }

      async _remove(key) {
        await strategy.removeItem(key);
      }

      _addListener() { /* external change notifications unsupported — single writer */ }
      _removeListener() { /* ditto */ }
    };
  },
};

module.exports = authPersistence;
