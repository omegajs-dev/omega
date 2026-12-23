// Remote config ("hot config"): a JSON document on the brand's site, so app behavior can be
// flipped without shipping a build. The URL, the cadence, the API and the gate pattern:
// docs/desktop/remote-config.md.
//
// These defaults are what `get()` returns BEFORE the first fetch completes (and any time a
// fetch fails with nothing cached), so consumer code at boot never sees `undefined`.
const DEFAULTS = Object.freeze({
  status:          'online',     // 'online' | 'maintenance' — app gates UI on this
  versionRequired: '0.0.0',      // installed apps below this should force-update
  defaults:        {},           // free-form per-app overrides
});
// initialize() is synchronous and never blocks app boot: the cached value (else DEFAULTS)
// is active at once, and the fetch runs behind it. Every successful fetch fires 'update',
// so a consumer runs its gates at boot AND again on 'update'.

const LoggerLite       = require('./logger-lite.js');
const fetch            = require('wonderful-fetch');
const { onUnlessOff } = require('@omega.js/config/env-when');
const { isPlainObject, mergeValue } = require('@omega.js/config/merge');
const formatFetchError = require('../utils/format-fetch-error.js');
const { isSecureRemoteUrl } = require('../utils/secure-remote-url.js');

const logger = new LoggerLite('remote-config');

const STORAGE_KEY = 'remoteConfig';
const FETCH_TIMEOUT_MS = 60 * 1000;       // 60s — generous; this is a once-an-hour fetch

const remoteConfigOn = onUnlessOff('remoteConfig.enabled');

const remoteConfig = {
  _initialized: false,
  _omega:       null,
  _data:        null,
  _intervalId:  null,
  _listeners:   new Set(),
  _url:         null,
  _enabled:     true,

  initialize(omega) {
    if (remoteConfig._initialized) return;
    remoteConfig._initialized = true;
    remoteConfig._omega = omega;

    // Always seed with safe defaults FIRST so any caller reading `get()` between
    // `initialize()` and the first successful fetch sees usable values (status:
    // 'online', versionRequired: '0.0.0', etc.) instead of undefined.
    remoteConfig._data = { ...DEFAULTS };

    // IPC: renderer reads via invoke. Registered BEFORE every early return
    // (disabled / no URL / transport gate) — the preload exposes these invokes
    // unconditionally, so an unregistered handler would reject every renderer
    // call instead of serving the defaults the early-return paths promise.
    omega.ipc.unhandle('desktop:remote-config:get');
    omega.ipc.handle('desktop:remote-config:get',         (path) => remoteConfig.get(path));
    omega.ipc.unhandle('desktop:remote-config:refresh-now');
    omega.ipc.handle('desktop:remote-config:refresh-now', () => remoteConfig.refreshNow());
    // Broadcast updates to renderers.
    remoteConfig.on('update', (data) => {
      omega.ipc.broadcast('desktop:remote-config:update', data);
    });

    const cfg = omega.config.remoteConfig || {};
    remoteConfig._enabled = remoteConfigOn(omega.config);

    if (!remoteConfig._enabled) {
      logger.log(`remote-config disabled (config.${remoteConfigOn.path} is false, or its section is)`);
      return;
    }

    // Resolve the fetch URL. Explicit override wins. Otherwise derive from
    // brand.url + the legacy convention path.
    if (cfg.url) {
      remoteConfig._url = cfg.url;
    } else if (omega.config.brand.url) {
      const base = String(omega.config.brand.url).replace(/\/$/, '');
      remoteConfig._url = `${base}/data/resources/main.json`;
    }

    if (!remoteConfig._url) {
      logger.warn('remote-config: no URL resolvable (set config.brand.url or config.remoteConfig.url) — using defaults only.');
      return;
    }

    // Transport gate: fetched values flip app behavior (force-update,
    // maintenance), so cleartext delivery is refused (loopback excepted for dev).
    if (!isSecureRemoteUrl(remoteConfig._url)) {
      logger.warn(`remote-config: refusing non-https URL "${remoteConfig._url}" — remote config only loads over TLS (localhost excepted); using defaults only.`);
      remoteConfig._url = null;
      return;
    }

    // Restore cached data on top of defaults (last-known-good wins over defaults
    // until the next successful fetch lands).
    const cached = omega.storage.get(STORAGE_KEY);
    if (isPlainObject(cached)) {
      remoteConfig._data = mergeValue(DEFAULTS, cached);
    }

    // Kick off the initial fetch — fire-and-forget, never blocks. A failure here
    // is non-fatal; we already have defaults (and possibly cache) seeded above.
    remoteConfig.refreshNow().catch((e) => logger.warn(`initial fetch failed (using defaults/cache): ${formatFetchError(e)}`));

    // Cadence: match auto-updater's feed-check (same "occasionally network-hits-the-internet"
    // job category). Auto-updater is wired BEFORE remote-config in boot sequence
    // so `_options` is always populated; testing collapses to 500ms via isTesting().
    const interval = omega.isTesting()
      ? 500
      : omega.autoUpdater._options.feedCheckIntervalMs;
    remoteConfig._intervalId = setInterval(() => {
      remoteConfig.refreshNow().catch((e) => logger.warn(`periodic fetch failed: ${formatFetchError(e)}`));
    }, interval);

    logger.log(`remote-config initialized — url=${remoteConfig._url} interval=${interval}ms (using defaults until first fetch)`);
  },

  // ─── Public API ─────────────────────────────────────────────────────────────

  // Read the current data. Cache-first, never blocks. Returns the full snapshot
  // (or a dot-path slice) — always something usable: defaults at boot, cached
  // value if a prior session got one, latest fetch result thereafter.
  get(path) {
    const data = remoteConfig._data || DEFAULTS;
    if (!path) return { ...data };
    const parts = String(path).split('.');
    let cur = data;
    for (const p of parts) {
      if (cur == null) return undefined;
      cur = cur[p];
    }
    return cur;
  },

  // Subscribe to fresh-fetch events. Use this to re-run any gates (force-update
  // checks, maintenance banners, etc.) when fresh server values arrive. Returns
  // an unsubscribe function.
  on(event, fn) {
    if (event !== 'update') {
      logger.warn(`remote-config: unknown event "${event}" (only "update" supported)`);
      return () => {};
    }
    remoteConfig._listeners.add(fn);
    return () => remoteConfig._listeners.delete(fn);
  },

  // Force a fetch right now. Returns the new data or null on failure (does NOT
  // throw — failure mode is "leave existing _data in place"). Used internally
  // for periodic ticks; consumers can call this to react to a "Check now" UI.
  async refreshNow() {
    if (!remoteConfig._enabled || !remoteConfig._url) return null;
    let data;
    try {
      data = await fetch(remoteConfig._url, {
        method:   'get',
        response: 'json',
        timeout:  FETCH_TIMEOUT_MS,
        tries:    2,
      });
    } catch (e) {
      // Periodic-poll failure is the common case (offline, server flap, DNS
      // hiccup). Leave _data untouched (defaults / cache / last-known-good)
      // and rethrow so the caller can decide whether to log/retry.
      throw e;
    }
    // Anything but an object (a list, a string) would replace the defaults whole
    if (!isPlainObject(data)) return null;

    // Layer fresh fetch on top of defaults so consumers can omit fields from
    // their hosted JSON and @omega.js/desktop still has sensible values.
    remoteConfig._data = mergeValue(DEFAULTS, data);
    remoteConfig._omega.storage.set(STORAGE_KEY, data);
    remoteConfig._emit('update', remoteConfig._data);
    logger.log(`remote-config refreshed (${remoteConfig._url})`);
    return remoteConfig._data;
  },

  // ─── Internals ──────────────────────────────────────────────────────────────

  _emit(event, payload) {
    for (const fn of remoteConfig._listeners) {
      try { fn(payload); } catch (e) { logger.warn(`listener for "${event}" threw: ${e.message}`); }
    }
  },

  // Test/teardown. Resets back to "uninitialized" — the next initialize() will
  // re-seed defaults, restore cache, kick off fetch.
  shutdown() {
    if (remoteConfig._intervalId) clearInterval(remoteConfig._intervalId);
    remoteConfig._intervalId = null;
    remoteConfig._initialized = false;
    remoteConfig._omega       = null;
    remoteConfig._data        = null;
    remoteConfig._listeners.clear();
    remoteConfig._url         = null;
    remoteConfig._enabled     = true;
  },
};

// Exported separately so tests + consumer-doc examples can import directly.
remoteConfig.DEFAULTS = DEFAULTS;

module.exports = remoteConfig;
