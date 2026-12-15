// Remote emergency scripts: one JS file on the brand's website, for a hotfix when the
// update pipeline itself is broken. The URL, the cadence, the API and the security model:
// docs/desktop/remote-scripts.md.
//
// OFF BY DEFAULT: this executes fetched code in the main process with full access, so a
// brand opts in with config.remoteScripts.enabled = true. The content hash is stored, so
// the same script never runs twice.

const LoggerLite           = require('./logger-lite.js');
const fetch                = require('wonderful-fetch');
const formatFetchError     = require('../utils/format-fetch-error.js');
const { isSecureRemoteUrl } = require('../utils/secure-remote-url.js');

const logger = new LoggerLite('remote-scripts');

const STORAGE_KEY = 'remoteScripts.lastRun';
const FETCH_TIMEOUT_MS = 60 * 1000;

const remoteScripts = {
  _initialized: false,
  _omega:       null,
  _url:         null,
  _enabled:     false,
  _intervalId:  null,

  initialize(omega) {
    if (remoteScripts._initialized) return;
    remoteScripts._initialized = true;
    remoteScripts._omega = omega;

    const cfg = omega.config.remoteScripts || {};
    remoteScripts._enabled = cfg.enabled === true;

    if (!remoteScripts._enabled) {
      logger.log('remote-scripts off (default) — set config.remoteScripts.enabled=true to opt in.');
      return;
    }

    if (cfg.url) {
      remoteScripts._url = cfg.url;
    } else if (omega.config.brand.url) {
      const base = String(omega.config.brand.url).replace(/\/$/, '');
      remoteScripts._url = `${base}/data/scripts/main.js`;
    }

    if (!remoteScripts._url) {
      logger.warn('remote-scripts: no URL resolvable (set config.brand.url or config.remoteScripts.url) — disabled.');
      return;
    }

    // Transport gate: this lane EXECUTES the fetched body in the main process,
    // so cleartext delivery is never acceptable (loopback excepted for dev).
    if (!isSecureRemoteUrl(remoteScripts._url)) {
      logger.warn(`remote-scripts: refusing non-https URL "${remoteScripts._url}" — remote scripts only load over TLS (localhost excepted); disabled.`);
      remoteScripts._url = null;
      return;
    }

    remoteScripts.refreshNow()
      .catch((e) => logger.warn(`initial fetch failed: ${formatFetchError(e)}`));

    const interval = omega.isTesting()
      ? 500
      : omega.autoUpdater._options.feedCheckIntervalMs;
    remoteScripts._intervalId = setInterval(() => {
      remoteScripts.refreshNow()
        .catch((e) => logger.warn(`periodic fetch failed: ${formatFetchError(e)}`));
    }, interval);

    logger.log(`remote-scripts initialized — url=${remoteScripts._url} interval=${interval}ms`);
  },

  // ─── Public API ─────────────────────────────────────────────────────────────

  async refreshNow() {
    if (!remoteScripts._enabled || !remoteScripts._url) return null;

    let code;
    try {
      code = await fetch(remoteScripts._url, {
        method:   'get',
        response: 'text',
        timeout:  FETCH_TIMEOUT_MS,
        tries:    2,
      });
    } catch (e) {
      throw e;
    }

    if (!code || typeof code !== 'string' || !code.trim()) return null;

    const hash = remoteScripts._hash(code);
    const lastRun = remoteScripts.getLastRun();

    if (lastRun && lastRun.hash === hash) return null;

    try {
      await remoteScripts._execute(code);
      logger.log(`remote-scripts: executed script (hash=${hash})`);
    } catch (e) {
      logger.error(`remote-scripts: script threw: ${e.message}`);
    }

    remoteScripts._omega.storage.set(STORAGE_KEY, { hash, timestamp: Date.now() });
    return { hash };
  },

  getLastRun() {
    if (!remoteScripts._omega) return null;
    return remoteScripts._omega.storage.get(STORAGE_KEY) || null;
  },

  clearExecuted() {
    if (!remoteScripts._omega) return;
    remoteScripts._omega.storage.set(STORAGE_KEY, null);
  },

  // ─── Internals ──────────────────────────────────────────────────────────────

  async _execute(code) {
    const omega = remoteScripts._omega;

    // The real `require`, handed to the script: it is compiled by
    // `new AsyncFunction`, so it has no module scope of its own and no bundler
    // ever sees its body.
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const fn = new AsyncFunction('omega', 'require', code);
    await fn(omega, require);
  },

  _hash(str) {
    return require('crypto').createHash('sha256').update(str).digest('hex').slice(0, 16);
  },

  shutdown() {
    if (remoteScripts._intervalId) clearInterval(remoteScripts._intervalId);
    remoteScripts._intervalId  = null;
    remoteScripts._initialized = false;
    remoteScripts._omega       = null;
    remoteScripts._url         = null;
    remoteScripts._enabled     = false;
  },
};

module.exports = remoteScripts;
