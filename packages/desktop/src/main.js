// The main-process runtime: ONE ready-made `omega` instance.
// Consumer entry: `const omega = require('@omega.js/desktop/main'); omega.initialize()`; config
// auto-loads (config/omega.json5). The boot sequence below delegates each step to a `lib/*.js` module.

const LoggerLite = require('./lib/logger-lite.js');
const { setEnvironment, ENVIRONMENT_VAR } = require('@omega.js/config/environment');
const { createRequest } = require('@omega.js/client/modules/request.js');
const { shownLink } = require('@omega.js/client/modules/shown-link.js');
const { shownArgv } = require('./utils/shown-argv.js');
const environment = require('./lib/_environment-mixin.js');
const lifecycle = require('./lib/_lifecycle-mixin.js');

const storage      = require('./lib/storage.js');
const theme        = require('./lib/theme.js');
const fontawesome  = require('./lib/fontawesome.js');
// Error reporting is the shared @omega.js/monitoring contract: the
// package's entry detects main vs renderer and forwards.
const sentry       = require('@omega.js/monitoring');
const protocol     = require('./lib/protocol.js');
const deepLink     = require('./lib/deep-link.js');
const appState     = require('./lib/app-state.js');
const ipc          = require('./lib/ipc.js');
const autoUpdater  = require('./lib/auto-updater.js');
const tray         = require('./lib/tray.js');
const menu         = require('./lib/menu.js');
const ctxMenu      = require('./lib/context-menu.js');
const startup      = require('./lib/startup.js');
const auth         = require('./lib/auth.js');
const windows      = require('./lib/window-manager.js');
const context      = require('./lib/context.js');
const usage        = require('./lib/usage.js');
const remoteConfig   = require('./lib/remote-config.js');
const remoteScripts  = require('./lib/remote-scripts.js');
const analytics      = require('./lib/analytics.js');
const push           = require('./lib/push.js');
const restartManager = require('./lib/restart-manager/index.js');
const { createBootGuard } = require('./lib/_boot-guard.js');

// At load, so no link that opens the app comes too early, and the framework hears
// second-instance ahead of every brand listener
deepLink.listenFirst();

/**
 * The main-process runtime. This module exports ONE instance of it; a consumer
 * never writes `new`, and awaits `initialize()` or `ready`. Every library is a
 * plain property (`omega.windows`, `omega.tray`, `omega.auth`, ...).
 */
class Omega {
  constructor() {
    this.config = null;
    this.logger = new LoggerLite('main');

    // Quit-vs-hide gating: the window-manager's `close` handler only hides the window
    // unless one of these is true. `_allowQuit` is a forced quit or an update install,
    // `_isQuitting` any quit `before-quit` saw.
    this._allowQuit  = false;
    this._isQuitting = false;

    // Public lib references (consumer code can call them by name)
    this.storage     = storage;
    this.theme       = theme;
    this.fontawesome = fontawesome;
    this.sentry      = sentry;
    this.protocol    = protocol;
    this.deepLink    = deepLink;
    this.appState    = appState;
    this.ipc         = ipc;
    this.autoUpdater = autoUpdater;
    this.tray        = tray;
    this.menu        = menu;
    this.contextMenu = ctxMenu;
    this.startup     = startup;
    this.auth        = auth;
    this.windows     = windows;
    this.context     = context;
    this.usage       = usage;
    this.remoteConfig   = remoteConfig;
    this.remoteScripts  = remoteScripts;
    this.analytics      = analytics;
    this.push           = push;
    this.restartManager = restartManager;

    /* @dev-only:start */
    this.devPalette     = require('./lib/dev-palette.js');
    /* @dev-only:end */

    // The harmonized API fetch (omega.request), the client base's shape: a
    // fresh Bearer token from main's session when signed in
    this._request = createRequest({
      getApiUrl: () => this.getApiUrl(),
      getIdToken: (force, uid) => this.auth.getIdToken(force, uid),
      hasBackend: () => this.config.backend,
    });

    // Settled by initialize(): resolves with the instance, rejects with the
    // error initialize() rethrows. A module that did not call initialize() can
    // still await it.
    this._readyResolve = null;
    this._readyReject = null;
    this.ready = new Promise((resolve, reject) => {
      this._readyResolve = resolve;
      this._readyReject = reject;
    });

    // A rejected boot nobody awaited must not surface as an unhandled
    // rejection; a consumer awaiting `ready` still sees the error, because this
    // catch hangs off a separate branch of the same promise.
    this.ready.catch(() => {});

    // The one boot guard: a boot that has not reached the auth step within the
    // fixed limit writes its last step to runtime.log and exits non-zero
    this._bootGuard = createBootGuard();
  }

  // Make an API request: `omega.request('/omega/user/token', { method: 'POST', body: {} })`,
  // with @omega.js/client's options (`auth: false`, `output: 'complete'`, `wakeup: true`)
  request(url, options) {
    return this._request(url, options);
  }

  /**
   * Boot the main process in the fixed order (docs/desktop/boot-sequence.md), and
   * settle `ready`.
   * @param {object|string} [consumerConfig] - a RESOLVED config, a project dir to resolve one from, or nothing.
   * @param {object} [options] - boot options (the test harness passes `skipWindowCreation`).
   * @returns {Promise<Omega>} the instance.
   */
  async initialize(consumerConfig, options) {
    try {
      await this._boot(consumerConfig, options);
    } catch (error) {
      this._readyReject(error);
      throw error;
    }

    this._readyResolve(this);

    return this;
  }

  async _boot(consumerConfig, options) {
    this._bootGuard.start();
    this._bootGuard.step('config');

    // An already-RESOLVED config object, a path to a consumer project dir, or nothing. With
    // nothing, the baked OMEGA_BUILD_JSON.config comes first (@omega.js/config's mainConfig,
    // all a packaged app's main process has), then <appRoot>/config/omega.json5 for an
    // unbundled dev load.
    if (typeof consumerConfig === 'string') {
      consumerConfig = loadResolvedConfig(consumerConfig);
    } else if (!consumerConfig) {
      // Try OMEGA_BUILD_JSON (set by DefinePlugin in packaged builds) first.
      if (typeof OMEGA_BUILD_JSON !== 'undefined' && OMEGA_BUILD_JSON?.config) {
        consumerConfig = OMEGA_BUILD_JSON.config;
      } else {
        const appRoot = require('./utils/app-root.js')();
        consumerConfig = loadResolvedConfig(appRoot);
      }
    }

    this.config = consumerConfig || {};
    this._options = options || {};

    // A lane that named OMEGA_ENVIRONMENT is NEVER overridden here: the test lanes boot a
    // PRODUCTION artifact with `testing`, and the baked word over theirs would turn every
    // isTesting() gate silently off. The baked word is the fallback for a packaged app,
    // which has no parent lane.
    if (!process.env[ENVIRONMENT_VAR] && this.config.environment) {
      setEnvironment(this.config.environment);
    }

    {
      const _app = require('electron').app;

      // The name comes first: the log path (app.getPath('logs')) is derived from it.
      const _productName = this.config.app?.productName || this.config.brand?.name;
      if (_productName) {
        _app.setName(_productName);
      }
      // The format first, so every line from boot on carries the lock-off pid tag
      LoggerLite.setSingleInstanceOff(this.protocol.singleInstanceOff(this.config));
    }

    this.logger.log(`Initializing @omega.js/desktop (main)... pid=${process.pid} platform=${process.platform} arch=${process.arch} packaged=${require('electron').app.isPackaged} argv=${shownArgv(process.argv.slice(1), this.config)}`);

    require('./utils/signing-status.js')(this.logger);

    // Schema validation. Hard-fail boot if required fields are missing: the rules of
    // `build.getConfig()` (@omega.js/config: shared schema + the desktop target
    // refinements), before any lib initializes, so a misconfigured app fails here and
    // not partway through boot with a confusing stack trace.
    {
      const { validateConfig, formatErrors } = require('@omega.js/config');
      // A packaged app's config is baked, build facts included: validate it as decorated. A rule
      // of a section the bake leaves out (`targets`, `platforms`) is silent here: the build asked it.
      const { errors } = validateConfig(this.config, { target: 'desktop', decorated: true });
      if (errors.length > 0) {
        throw new Error(`@omega.js/desktop: config validation failed. Fix the following in config/omega.json5:\n${formatErrors(errors)}`);
      }
    }

    // electron is a peer dep, main process only (we're in main.js, always defined).
    const electron = require('electron');
    const app = electron.app;

    // Lifecycle event logging. These are the high-signal app-level events worth tracing
    // when something goes wrong: quit reasons, window-all-closed, will-finish-launching,
    // ready, render-process-gone, child-process-gone. All cheap to log; one line each.
    app.on('before-quit', () => {
      this._isQuitting = true;
      this.logger.log('app event: before-quit (entering quit sequence: close events bypass hide-on-close)');
    });
    app.on('will-quit', () => this.logger.log('app event: will-quit'));
    app.on('quit', (_e, exitCode) => this.logger.log(`app event: quit code=${exitCode}`));
    app.on('window-all-closed', () => this.logger.log('app event: window-all-closed'));
    app.on('render-process-gone', (_e, webContents, details) => this.logger.warn(`app event: render-process-gone reason=${details.reason} exitCode=${details.exitCode}`));
    app.on('child-process-gone', (_e, details) => this.logger.warn(`app event: child-process-gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`));
    app.on('activate', () => this.logger.log('app event: activate (macOS: dock click or app re-launch)'));
    app.on('open-url', (_e, url) => this.logger.log(`app event: open-url url=${shownLink(url)}`));
    app.on('open-file', (_e, p) => this.logger.log(`app event: open-file path=${p}`));

    // Process-level signals that bypass Electron's app events. Catches uncaught exceptions
    // so we never crash silently: combined with electron-log file transport, this means
    // ANY unhandled throw lands in runtime.log rather than disappearing into stderr.
    process.on('uncaughtException', (e) => {
      // EPIPE = stdout/stderr pipe closed (CLI consumer hung up). Logging it would
      // write to console, which triggers another EPIPE, cascading into thousands of
      // identical log entries. Exit cleanly: standard Unix behavior.
      if (e?.code === 'EPIPE') {
        process.exit(0);
        return;
      }
      this.logger.error(`uncaughtException: ${e?.stack || e?.message || String(e)}`);
    });
    process.on('unhandledRejection', (reason) => {
      this.logger.error(`unhandledRejection: ${reason?.stack || reason?.message || String(reason)}`);
    });
    process.on('exit', (code) => {
      // electron-log's file transport flushes synchronously, so this last line lands.
      this.logger.log(`process exit code=${code}`);
    });

    // 1. Apply early startup-mode hide. For `mode: 'hidden'` we call app.dock.hide() *before*
    //    anything else so macOS spends as little time animating the dock entry as possible.
    //    In packaged builds the Info.plist's LSUIElement (injected by gulp/build-config when
    //    startup.mode === 'hidden') prevents the bounce entirely.
    this._bootGuard.step('startup-early');
    this.startup._omega = this;
    this.startup._electron = electron || null;
    this.startup.applyEarly();

    // 1a. Test stealth: app.dock.hide() flips the accessory policy, so a launching test app
    //     never takes the keyboard focus. Must run BEFORE app ready: activation happens
    //     when the app finishes launching.
    if (process.platform === 'darwin' && require('./utils/test-stealth.js')(this)) {
      app.dock.hide();
      this.logger.log('test stealth: app activation suppressed (dock hidden / accessory policy), launch will not steal focus');
    }

    // 1a-ii. Test stealth for EVERY BrowserWindow, the RAW ones that never pass through
    //        lib/window-manager included. The predicate is asked PER WINDOW, because a
    //        suite flips OMEGA_TEST_SHOW mid-run.
    if (this.isTesting()) {
      app.on('browser-window-created', (_event, win) => {
        if (!require('./utils/test-stealth.js')(this)) return;
        require('./utils/stealth-window.js').applyStealth(win);
      });
      // webContents.focus() is NOT covered by the window stealth above: it reaches the
      // native window directly and makes the invisible window KEY, so the test app grabs
      // the developer's keyboard. A no-op is safe: synthetic input targets a webContents
      // and never depends on the OS key window.
      app.on('web-contents-created', (_event, wc) => {
        if (!require('./utils/test-stealth.js')(this)) return;
        wc.focus = () => {};
      });
      this.logger.log('test stealth: every BrowserWindow (raw ones included) surfaces invisible + unfocusable, webContents.focus() suppressed (OMEGA_TEST_SHOW=1 to watch)');
    }

    // 1b. Isolate the userData path per environment, so a dev or test run never touches
    //     installed-app data. MUST run before storage.initialize(), which reads the path. The
    //     testing one is wiped at BOOT (OMEGA_TEST_KEEP_USERDATA=1 keeps it), with retries:
    //     the app of the run before may still write there while it closes.
    this._bootGuard.step('user-data');
    if (this.isTesting()) {
      const before = app.getPath('userData');
      const after  = `${before} (Testing)`;
      const keep   = process.env.OMEGA_TEST_KEEP_USERDATA === '1';
      if (!keep) {
        require('fs').rmSync(after, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 });
      }
      app.setPath('userData', after);
      this.logger.log(`userData path: ${before} -> ${after} (testing mode, ${keep ? 'kept' : 'wiped at boot'})`);
    } else if (!this.isProduction()) {
      const before = app.getPath('userData');
      const after  = `${before} (Development)`;
      app.setPath('userData', after);
      this.logger.log(`userData path: ${before} -> ${after} (dev mode)`);
    } else {
      this.logger.log(`userData path: ${app.getPath('userData')} (production)`);
    }

    // 1c. Set the global user agent fallback (utils/user-agent.js): a branded UA on
    //     every BrowserWindow load, fetch and electron-updater download.
    require('./utils/user-agent.js')(this);

    // 2. IPC bus online first: storage and other libs register handlers on it
    this._bootGuard.step('ipc');
    this.ipc.initialize(this);

    // 3. Storage (precedes sentry + auth so opt-out + persisted session are honored)
    this._bootGuard.step('storage');
    await this.storage.initialize(this);

    // 3b. Theme: sets nativeTheme.themeSource from the persisted override / config
    //     default, so every renderer (and native UI) resolves the right appearance
    //     from its very first paint. Needs storage (override) + ipc (handlers) only.
    this._bootGuard.step('theme');
    this.theme.initialize(this);

    // 3c. FontAwesome: serves the bundled icon SVGs to renderers over IPC
    //     (desktop:fontawesome:get). Needs ipc only.
    this._bootGuard.step('fontawesome');
    this.fontawesome.initialize(this);

    // 4. Sentry (earliest catchable global handler)
    this._bootGuard.step('sentry');
    this.sentry.initialize(this);

    // 5. Protocol (single-instance lock + custom URL scheme)
    this._bootGuard.step('protocol');
    this.protocol.initialize(this);

    // Only the lock's holder clears runtime.log, so a duplicate never erases the running copy's lines
    LoggerLite.clearEarlierLaunches(this.protocol.hasSingleInstanceLock());

    if (!this.protocol.hasSingleInstanceLock()) {
      // Quit the duplicate AND halt the boot: returning normally would resolve
      // initialize(), letting the consumer's .then() run its whole main.js (servers,
      // shared files, IPC) against a dying Electron. The duplicate must go quietly.
      // The returned promise intentionally never settles; the process exits first.
      this.logger.warn('Single-instance lock lost. Quitting this duplicate instance.');
      this._bootGuard.stop();
      app.quit();
      return new Promise(() => {});
    }

    // 6. Deep links: register omega's own routes. The roads are open since the module
    //    load, and what they brought is held until step 14.
    this._bootGuard.step('deep-link');
    this.deepLink.initialize(this);

    // 7. App state (first-launch / crash / startup-context flags)
    this._bootGuard.step('app-state');
    await this.appState.initialize(this);

    // 7b. Runtime context: session id, deviceId, OS info, async geolocation fetch.
    // Must run AFTER storage (writes deviceId + cached geolocation to storage) and
    // BEFORE analytics (which reads context.session.deviceId). Async but the geolocation
    // fetch is fire-and-forget so this returns quickly.
    this._bootGuard.step('context');
    await this.context.initialize(this);

    // 7c. Usage tracking: opens / hours-total / hours-this-session. Stores only
    // storage.usage.hoursTotal and reads the rest from app state, so it runs after it.
    this._bootGuard.step('usage');
    this.usage.initialize(this);

    // 8. Wait for app readiness before any UI
    this._bootGuard.step('when-ready');
    await app.whenReady();

    // 9. Auto-updater (queues check, never blocks UI)
    this._bootGuard.step('auto-updater');
    this.autoUpdater.initialize(this);

    // 10. Tray + menu + context menu
    this._bootGuard.step('tray');
    this.tray.initialize(this);
    this._bootGuard.step('menu');
    this.menu.initialize(this);
    this._bootGuard.step('context-menu');
    this.contextMenu.initialize(this);

    // 11. Open-at-login + hide-on-startup state sync
    this._bootGuard.step('startup');
    this.startup.initialize(this);

    // The guard ends here: the auth step may wait on a macOS keychain prompt
    this._bootGuard.stop();

    // 12. Auth (main-side Firebase Auth source of truth, IPC handlers for renderers)
    await this.auth.initialize(this);

    // 12b. Remote config: fetches `<brand.url>/data/resources/main.json` for hot
    // config flips (force-update gate, default user agents, etc.). Polls hourly.
    // Wired AFTER auto-updater so it can inherit feedCheckIntervalMs from there.
    this.remoteConfig.initialize(this);

    // 12c. Remote scripts: fetches `<brand.url>/data/scripts/main.json` for
    // emergency hotfixes (force-update, storage patches, etc.) when the normal
    // update pipeline is broken. Same polling cadence as remote-config.
    this.remoteScripts.initialize(this);

    // 12d. Analytics: GA4 via Measurement Protocol. Wired AFTER auth so it can
    // listen to it and flip user_id automatically.
    this.analytics.initialize(this);

    // 12d-ii. Push: `omega.push.send()` to the brand's phone apps. It reads nothing until a send
    this.push.initialize(this);

    // 12e. Restart Manager: the external guardian app that relaunches us if we crash. It
    // is installed silently when missing. When it skips itself, and why:
    // docs/desktop/restart-manager.md § Bail conditions.
    this.restartManager.initialize(this);

    /* @dev-only:start */
    // 12f. The DEV panel: what its page asks of main. The windows lib puts it on `main`.
    this.devPalette.initialize(this);
    /* @dev-only:end */

    // 13. The windows lib registers app-level handlers but does NOT create any window: the
    //     consumer's main.js calls `omega.windows.create('main')` when it wants UI.
    this.windows.initialize(this);

    this._initialized = true;

    // 14. Let the links out that came in during the start, once the account is here: a route
    // finds the person signed in, with their plan. Nothing else waits for it. They go behind
    // initialize().then() in any case, where a brand adds its routes and makes its windows.
    this.deepLink.ready(this.auth.settled);

    this.logger.log('@omega.js/desktop (main) initialized.');

    // Boot test harness (utils/boot-harness.js): runs against the live instance AFTER
    // all libs are up, only when the boot test lane spawned this process.
    require('./utils/boot-harness.js')(this);
  }

  // Require: lets consumer main-process code load @omega.js/desktop's bundled dependencies at runtime
  // (e.g. `omega.require('fs-jetpack')`). Resolves from @omega.js/desktop's module context, not the
  // consumer's. Mirrors @omega.js/backend's omega.require(). For build-time resolution, the
  // bundle task's framework-deps resolve hook handles this automatically.
  require(name) {
    return require(name);
  }

  static require(name) {
    return require(name);
  }
}

// The environment and URL helpers, and quit/relaunch: methods on the instance,
// each concern in its own lib file
Object.assign(Omega.prototype, environment, lifecycle);

function loadResolvedConfig(projectDir) {
  // @omega.js/config is vendored into dist (and bundled from there): it
  // finds config/omega.json5 under the project dir and resolves the desktop target
  // (shared sections + targets.desktop overlaid, brand-monorepo walk-up included).
  const { hasOmegaConfig, loadConfig } = require('@omega.js/config');

  if (!hasOmegaConfig(projectDir)) {
    return {};
  }

  return loadConfig(projectDir, 'desktop').config;
}

// The ONE instance, initialized by the consumer's src/main.js
const omega = new Omega();

module.exports = omega;
module.exports.Omega = Omega;
