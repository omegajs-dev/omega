// Auto-updater: electron-updater behind a startup check, an hourly feed check, a
// one-minute idle evaluation that decides when to install, and a 30-day gate that forces
// a pending install. The triggers, the state machine, the dev simulator and the renderer
// surface: docs/desktop/auto-updater.md.
//
// The 30-day timer counts from the FIRST download and no later one resets it; it is
// cleared only when the app launches at the pending version.

const { onUnlessOff } = require('@omega.js/config/env-when');
const LoggerLite = require('./logger-lite.js');
const logger = new LoggerLite('auto-updater');

const STORAGE_KEY = 'autoUpdater';

const updaterOn = onUnlessOff('autoUpdate.enabled');

// How long the user must be idle before a downloaded update installs itself. Hardcoded,
// not config-shaped: tune here. The test values let a real download, idle wait and
// install fit inside a test run (docs/desktop/auto-updater.md § Idle-aware install).
const IDLE_INSTALL_THRESHOLD_MS         = 15 * 60 * 1000;   // 15 min — production
const IDLE_INSTALL_THRESHOLD_MS_TESTING =      3 * 1000;    // 3 sec  — when isTesting()
const IDLE_TICK_MS_TESTING              =          500;     // 500ms periodic tick when testing

// The dev simulator's scenarios. Doubles as the OMEGA_DEV_UPDATE value set and the
// argument set simulate() accepts, so the env var and the menu trigger can never drift.
const SIMULATION_SCENARIOS = ['available', 'unavailable', 'error'];

// The version the simulator claims to have downloaded. A RESERVED sentinel: the
// reconciler discards any stored pendingUpdate carrying it (see _reconcilePendingUpdate),
// so an app must never ship a real release at this version.
const SIMULATED_VERSION = '999.0.0';

// Never merge the two timers: the feed check is an HTTP request from every running copy,
// and at the idle evaluator's cadence (in-process arithmetic) it would hammer GitHub at
// 60 times the necessary rate.
const DEFAULTS = {
  startupDelayMs:           10 * 1000,           // 10s after whenReady
  feedCheckIntervalMs:      60 * 60 * 1000,      // 1h — feed poll cadence
  idleEvalIntervalMs:        1 * 60 * 1000,      // 1m — idle-install evaluator cadence
  maxAgeMs:                 30 * 24 * 60 * 60 * 1000,  // 30 days
  autoDownload:          true,
};

// Fresh state object so a single `Object.assign` never bleeds between instances or test runs.
function freshState() {
  return {
    code:          'idle',
    version:       null,
    percent:       0,
    error:         null,
    downloadedAt:  null,
    lastCheckedAt: null,
  };
}

// The env OMEGA_DEV_UPDATE is read from, live. Never a property of the updater: printing
// it, or the app that holds it, must not show the shell's secrets.
let updaterEnv = process.env;

const autoUpdater = {
  _initialized: false,
  _omega:       null,
  _enabled:     true,
  _library:     null,
  _options:     null,
  _state:       freshState(),
  _feedCheckIntervalId: null,
  _idleEvalIntervalId:  null,
  _pendingTimers: [],
  _userInitiated: false,
  _devSimulating: false,          // a cascade is running RIGHT NOW (re-entrancy guard)
  _devSimulationSession: false,   // this process has simulated at least once (see _isSimulating)

  // Idle-aware install state.
  _lastActivityAt:     Date.now(),     // bumped by markActive(); seed to "now" so we don't auto-install the instant we boot
  _promptedForVersion: null,           // version string we've already prompted about — never prompt twice for the same version
  _activityHooksWired: false,          // guard: only wire main-side activity listeners once per process

  async initialize(omega, { env = process.env } = {}) {
    updaterEnv = env;
    autoUpdater._omega = omega;
    autoUpdater._initialized = true;
    autoUpdater._state = freshState();

    const cfg = (omega && omega.config && omega.config.autoUpdate) || {};
    autoUpdater._options = { ...DEFAULTS, ...cfg };
    autoUpdater._enabled = updaterOn(omega.config);

    // IPC: renderer status query + actions, BEFORE the off switch: the preload exposes
    // these calls whatever the config says, and one with no handler rejects in the page.
    // Unhandle first so re-init is idempotent.
    if (omega && omega.ipc) {
      const channels = [
        ['desktop:auto-updater:status',     async () => autoUpdater.getStatus()],
        ['desktop:auto-updater:check-now',  async () => autoUpdater.checkNow({ userInitiated: true })],
        ['desktop:auto-updater:install-now', async () => autoUpdater.installNow()],
      ];
      for (const [chan, fn] of channels) {
        omega.ipc.unhandle(chan);
        omega.ipc.handle(chan, fn);
      }
    }

    if (!autoUpdater._enabled) {
      logger.log(`auto-updater disabled (config.${updaterOn.path} is false, or its section is)`);
      return;
    }

    // 1. Reconcile any pending update from a prior session.
    autoUpdater._reconcilePendingUpdate();

    // 2. Wire the electron-updater instance (or dev simulator).
    if (autoUpdater._isSimulating()) {
      logger.log(`Dev simulation mode active (OMEGA_DEV_UPDATE=${env.OMEGA_DEV_UPDATE})`);
      autoUpdater._wireDevSimulator();
    } else {
      autoUpdater._wireElectronUpdater();
    }

    // 3. The renderer half of the activity signal the idle install reads.
    if (omega && omega.ipc) {
      // Activity ping from preload (debounced renderer-side mouse/keyboard/focus).
      // Listener (not handle) — fire-and-forget, no response needed. Set-backed
      // listener registry deduplicates same-fn re-adds, so re-init is safe.
      if (typeof omega.ipc.on === 'function') {
        omega.ipc.on('desktop:auto-updater:activity', autoUpdater._onActivityIpc);
      }
    }

    // 3b. Wire main-side activity hooks (browser-window focus, tray clicks, menu
    // invocations, deep-link arrivals — see _wireActivityHooks). One-shot per process.
    autoUpdater._wireActivityHooks();

    // 4. Schedule startup check (non-blocking).
    const startupDelay = autoUpdater._options.startupDelayMs;
    autoUpdater._pendingTimers.push(setTimeout(() => {
      autoUpdater.checkNow({ userInitiated: false }).catch((e) => logger.warn(`startup check failed: ${e.message}`));
    }, startupDelay));

    // 5. Schedule the two independent timers (why two: DEFAULTS above). The feed-check
    // tick also enforces the 30-day max-age gate.
    const isTesting = omega.isTesting();
    const feedInterval = isTesting ? IDLE_TICK_MS_TESTING : autoUpdater._options.feedCheckIntervalMs;
    const idleInterval = isTesting ? IDLE_TICK_MS_TESTING : autoUpdater._options.idleEvalIntervalMs;

    if (feedInterval > 0) {
      autoUpdater._feedCheckIntervalId = setInterval(() => autoUpdater._feedCheckTick(), feedInterval);
    }
    if (idleInterval > 0) {
      autoUpdater._idleEvalIntervalId  = setInterval(() => autoUpdater._idleEvalTick(),  idleInterval);
    }

    logger.log(`auto-updater initialized (feed-check=${feedInterval}ms, idle-eval=${idleInterval}ms, maxAge=${autoUpdater._options.maxAgeMs}ms, idle-install threshold=${autoUpdater._idleThresholdMs() / 1000}s${isTesting ? ' [testing]' : ''})`);
  },

  // Feed-check tick — hits the GitHub release feed. Expensive (HTTP). Also enforces
  // the 30-day max-age gate since this is the slower-cadence tick.
  async _feedCheckTick() {
    try {
      await autoUpdater.checkNow({ userInitiated: false });
    } catch (e) {
      logger.warn(`feed-check failed: ${e.message}`);
    }
    autoUpdater._enforceMaxAgeGate();
  },

  // Idle-eval tick — cheap, no network. Just decides whether to install the
  // already-downloaded update. Runs frequently so a downloaded update installs
  // promptly when the user steps away (rather than waiting for the next hourly
  // feed-check).
  _idleEvalTick() {
    autoUpdater._evaluateIdleInstall();
  },

  // Public API ─────────────────────────────────────────────────────────────────────

  getStatus() {
    return { ...autoUpdater._state };
  },

  async checkNow(opts) {
    opts = opts || {};
    // The menu, the tray and the renderer call this whatever the config says
    if (!autoUpdater._enabled) {
      logger.log('Skipping check: the updater is off in config');
      return autoUpdater.getStatus();
    }
    autoUpdater._state.lastCheckedAt = Date.now();

    if (!autoUpdater._readyToCheck()) {
      // Return without touching _userInitiated, which flips only when a new check really
      // starts: a click during a background check would otherwise set it, and
      // _evaluateIdleInstall() would then skip the auto-install.
      logger.log(`Skipping check — current state=${autoUpdater._state.code}`);
      return autoUpdater.getStatus();
    }
    autoUpdater._userInitiated = !!opts.userInitiated;

    if (autoUpdater._isSimulating()) {
      autoUpdater._runDevSimulation();
      return autoUpdater.getStatus();
    }

    if (!autoUpdater._library) {
      logger.warn('checkNow() called before library wired.');
      return autoUpdater.getStatus();
    }

    try {
      await autoUpdater._library.checkForUpdates();
    } catch (e) {
      autoUpdater._setState({ code: 'error', error: { message: e.message } });
    }
    return autoUpdater.getStatus();
  },

  // Dev-only runtime trigger for the update simulator (View > Developer > Simulate update):
  // the cascade OMEGA_DEV_UPDATE drives at boot, per call. Resolves once the cascade is
  // RUNNING, like checkNow(); the terminal state arrives over the status broadcast later.
  async simulate(scenario) {
    const name = String(scenario || '').toLowerCase();
    if (!name) {
      throw new Error(`simulate(): scenario required, one of ${SIMULATION_SCENARIOS.join('|')}`);
    }
    if (!SIMULATION_SCENARIOS.includes(name)) {
      throw new Error(`simulate(): unknown scenario "${scenario}". Expected one of: ${SIMULATION_SCENARIOS.join(', ')}.`);
    }

    // Same doctrine as _isSimulating(): a packaged production build may simulate, but
    // only when it was LAUNCHED for QA with OMEGA_DEV_UPDATE set. Without that opt-in a
    // shipped binary must never be talked into faking an update it cannot deliver.
    if (autoUpdater._omega.isProduction() && !autoUpdater._isSimulating()) {
      throw new Error('simulate(): refused in a production build. Relaunch with OMEGA_DEV_UPDATE set to simulate updates.');
    }

    // A cascade runs on fire-and-forget timers, so a second one cannot share the state
    // machine with the first: it would reset the state to idle underneath it and then
    // lose its own scenario to _runDevSimulation's re-entrancy guard. Refuse loudly
    // rather than accept a call that silently does nothing.
    if (autoUpdater._devSimulating) {
      logger.warn(`simulate(${name}): refused, a simulation is already running.`);
      throw new Error('simulate(): a simulation is already running. Wait for it to finish before starting another.');
    }

    // Swap in the synthetic library and LEAVE it for the rest of the session; relaunch to
    // get the real updater back. Swapping back is not safe: the cascade is fire-and-forget,
    // and the real library's listeners are still attached, so a feed check landing
    // mid-cascade would overwrite the synthetic states.
    autoUpdater._wireDevSimulator();

    // Latch the session ON with the swap, never apart from it: the two facts (a
    // synthetic library is wired / the updater is simulating) must not disagree.
    autoUpdater._devSimulationSession = true;

    // Clear the visible state so a second simulation does not inherit the version,
    // percent, or error the previous one left behind. downloadedAt is deliberately
    // kept: the 30-day pending-update record is not ours to erase.
    autoUpdater._userInitiated = true;   // keeps the idle-eval tick from installing a simulated download
    autoUpdater._setState({ code: 'idle', version: null, percent: 0, error: null, lastCheckedAt: Date.now() });

    logger.log(`simulate(${name}): running the dev update cascade`);
    await autoUpdater._library.checkForUpdates(name);
    return autoUpdater.getStatus();
  },

  // Bump the activity timestamp. Called automatically by the built-in activity hooks
  // (renderer mouse/keyboard, browser-window focus). Consumer code can also call this
  // directly from anywhere (`omega.autoUpdater.markActive()`) to force-bump on
  // app-specific activity.
  markActive() {
    autoUpdater._lastActivityAt = Date.now();
  },

  // Named handler for the IPC activity listener so the listener registry's Set-based
  // dedupe collapses repeated re-init calls into one entry.
  _onActivityIpc() {
    autoUpdater.markActive();
  },

  async installNow() {
    if (autoUpdater._state.code !== 'downloaded') {
      logger.log(`installNow ignored — state=${autoUpdater._state.code}`);
      return false;
    }
    if (autoUpdater._isSimulating()) {
      logger.log('Dev mode — skipping real quitAndInstall().');
      return true;
    }
    // Let the windows really close: without this flag the window-manager's hide-on-close
    // handler, which runs FIRST, prevents the close and the install only hides the window.
    if (autoUpdater._omega) {
      autoUpdater._omega._allowQuit = true;
    }
    if (autoUpdater._library && typeof autoUpdater._library.quitAndInstall === 'function') {
      autoUpdater._library.quitAndInstall();
      return true;
    }
    return false;
  },

  // Lifecycle teardown — used by tests.
  shutdown() {
    if (autoUpdater._feedCheckIntervalId) clearInterval(autoUpdater._feedCheckIntervalId);
    if (autoUpdater._idleEvalIntervalId)  clearInterval(autoUpdater._idleEvalIntervalId);
    autoUpdater._pendingTimers.forEach((t) => clearTimeout(t));
    autoUpdater._feedCheckIntervalId = null;
    autoUpdater._idleEvalIntervalId  = null;
    autoUpdater._pendingTimers = [];
    autoUpdater._initialized   = false;
    autoUpdater._enabled       = true;
    autoUpdater._library       = null;
    autoUpdater._userInitiated = false;
    autoUpdater._devSimulating = false;
    autoUpdater._devSimulationSession = false;
    autoUpdater._promptedForVersion = null;
    autoUpdater._activityHooksWired = false;

    const omega = autoUpdater._omega;
    if (omega && omega.ipc && typeof omega.ipc.unhandle === 'function') {
      ['desktop:auto-updater:status', 'desktop:auto-updater:check-now', 'desktop:auto-updater:install-now'].forEach((c) => {
        omega.ipc.unhandle(c);
      });
    }
  },

  // Internals ──────────────────────────────────────────────────────────────────────

  // NOT the same as `omega.isDevelopment()`: a packaged build can run with
  // OMEGA_DEV_UPDATE set for QA. The session latch is needed beside the env var because
  // simulate() leaves the synthetic library wired, and this flag is all that keeps its
  // fake 'downloaded' out of the real install path.
  _isSimulating() {
    return !!updaterEnv.OMEGA_DEV_UPDATE || autoUpdater._devSimulationSession;
  },

  _idleThresholdMs() {
    return autoUpdater._omega.isTesting() ? IDLE_INSTALL_THRESHOLD_MS_TESTING : IDLE_INSTALL_THRESHOLD_MS;
  },

  _readyToCheck() {
    // Don't re-check while we're already mid-flight (checking/available/downloading) or sitting
    // on a downloaded update waiting to install — re-checking would just re-download the same thing.
    return ['idle', 'not-available', 'error'].includes(autoUpdater._state.code);
  },

  _setState(patch) {
    const prevCode = autoUpdater._state.code;
    autoUpdater._state = { ...autoUpdater._state, ...patch };
    autoUpdater._broadcastStatus();

    // No install trigger here on purpose: the idle-eval tick (`_evaluateIdleInstall`)
    // decides, so an active user can reach a natural pause before any prompt fires.
  },

  // Auto-install a downloaded update once the user is idle, else prompt once per version.
  // Called from the idle-eval tick; the 30-day gate runs on the feed-check tick.
  _evaluateIdleInstall() {
    if (autoUpdater._state.code !== 'downloaded') return;
    if (autoUpdater._userInitiated) return;        // user-initiated path — consumer UI owns the install affordance
    if (autoUpdater._isSimulating()) return;          // dev simulator never really installs

    const idleMs = Date.now() - autoUpdater._lastActivityAt;
    const threshold = autoUpdater._idleThresholdMs();
    if (idleMs >= threshold) {
      logger.log(`User idle for ${Math.round(idleMs / 1000)}s (threshold=${Math.round(threshold / 1000)}s) — auto-installing update v${autoUpdater._state.version}.`);
      // installNow is async; any internal throw becomes a rejection caught by
      // the global unhandledRejection handler in main.js.
      autoUpdater.installNow().catch((e) => logger.warn(`idle auto-install failed: ${e.message}`));
      return;
    }

    // User is active — prompt once per version.
    const v = autoUpdater._state.version;
    if (v && autoUpdater._promptedForVersion !== v) {
      autoUpdater._promptedForVersion = v;
      autoUpdater._promptToInstall(v).catch((e) => logger.warn(`install prompt failed: ${e.message}`));
    }
  },

  // Show a native dialog asking the user to restart now. Non-blocking (fire-and-forget).
  // Dismissal ("Later") is fine — the watcher keeps polling and will auto-install once
  // the user goes idle.
  async _promptToInstall(version) {
    // BEFORE the native dialog in a test run: it is modal and nothing can dismiss it from
    // code. A test that asserts the prompt overrides `_promptToInstall` itself.
    if (autoUpdater._omega.isTesting()) {
      logger.log(`Test mode: _promptToInstall(${version}) — skipped native dialog.`);
      return;
    }

    const { dialog, BrowserWindow } = require('electron');
    if (!dialog) return;        // renderer/preload context — no dialog API

    const focusedWindow = BrowserWindow.getFocusedWindow();
    const productName = autoUpdater._omega.config.app?.productName
      || autoUpdater._omega.config.brand.name;

    // showMessageBox CAN reject (e.g. dialog destroyed, no display) — wrap just
    // the call. Synchronous setup above doesn't need a try.
    let result;
    try {
      result = await dialog.showMessageBox(focusedWindow, {
        type:      'info',
        buttons:   ['Restart Now', 'Later'],
        defaultId: 0,
        cancelId:  1,
        title:     'Update Ready',
        message:   `${productName} is ready to install version ${version}.`,
        detail:    `Restart to apply the update now, or it will install automatically the next time you're idle.`,
      });
    } catch (e) {
      logger.warn(`_promptToInstall: dialog.showMessageBox failed: ${e.message}`);
      return;
    }

    if (result.response === 0) {
      logger.log(`User accepted install prompt — installing v${version}.`);
      autoUpdater.installNow();
    } else {
      logger.log(`User dismissed install prompt for v${version} — watcher continues.`);
      // Bump activity so we don't re-prompt within the same tick window.
      autoUpdater.markActive();
    }
  },

  // Wire the main-process activity signal, window focus, once per process. Renderer
  // activity comes over IPC from preload. A deep link deliberately does NOT count (the
  // user may have clicked it and walked away); a consumer that wants one counted calls
  // markActive().
  _wireActivityHooks() {
    if (autoUpdater._activityHooksWired) return;
    autoUpdater._activityHooksWired = true;

    const { app } = require('electron');
    app.on('browser-window-focus', () => autoUpdater.markActive());
  },

  _broadcastStatus() {
    const omega = autoUpdater._omega;
    if (omega && omega.ipc && typeof omega.ipc.broadcast === 'function') {
      omega.ipc.broadcast('desktop:auto-updater:status', autoUpdater.getStatus());
    }
    autoUpdater._updateMenuItem();
    autoUpdater._updateTrayItem();
    logger.log(`status → ${autoUpdater._state.code}${autoUpdater._state.version ? ` v${autoUpdater._state.version}` : ''}${autoUpdater._state.percent ? ` (${autoUpdater._state.percent}%)` : ''}`);
  },

  // Compute the label + enabled fields for any "check for updates" UI item from current state.
  // Used by both the menu and tray patchers so they stay in lockstep.
  _menuItemFieldsForState() {
    const s = autoUpdater._state;
    let label, enabled = true;
    switch (s.code) {
      case 'checking':       label = 'Checking for Updates...';                       enabled = false; break;
      case 'available':      label = `Downloading Update v${s.version || ''}...`;     enabled = false; break;
      case 'downloading':    label = `Downloading Update (${Math.round(s.percent)}%)`; enabled = false; break;
      case 'downloaded':     label = `Restart to Update v${s.version || ''}`;         enabled = true;  break;
      case 'not-available':  label = 'You\'re up to date';                            enabled = true;  break;
      case 'error':          label = 'Check for Updates...';                          enabled = true;  break;
      case 'idle':
      default:               label = 'Check for Updates...';                          enabled = true;  break;
    }
    return { label, enabled };
  },

  // Reflect updater state into the @omega.js/desktop Check-for-Updates item. The item lives under
  // `main/check-for-updates` on macOS (App menu) and `help/check-for-updates` on win/linux —
  // we just patch whichever one exists. Consumer can remove either via
  // omega.menu.remove('main/check-for-updates') in their integrations/menu/index.js.
  _updateMenuItem() {
    const omega = autoUpdater._omega;
    const { label, enabled } = autoUpdater._menuItemFieldsForState();

    // Patch whichever id-path exists. .update() returns false (and warns) if missing,
    // so try both without doubling up on warnings — silence by checking has() first.
    if (omega.menu.has('main/check-for-updates')) {
      omega.menu.update('main/check-for-updates', { label, enabled });
    } else if (omega.menu.has('help/check-for-updates')) {
      omega.menu.update('help/check-for-updates', { label, enabled });
    }
  },

  // Reflect updater state into the tray's `check-for-updates` item, if present. Same
  // label/enabled semantics as the menu item — keeps both UIs in lockstep.
  _updateTrayItem() {
    const omega = autoUpdater._omega;
    const { label, enabled } = autoUpdater._menuItemFieldsForState();

    if (omega.tray.has('check-for-updates')) {
      omega.tray.update('check-for-updates', { label, enabled });
    }
  },

  // 30-day gate ────────────────────────────────────────────────────────────────────

  _reconcilePendingUpdate() {
    const omega = autoUpdater._omega;
    const pending = omega.storage.get(`${STORAGE_KEY}.pendingUpdate`);
    if (!pending || !pending.downloadedAt) return;

    // A simulated record (an older build could write one) never matches the clear-on-apply
    // check below. Discard it here, or its fake timestamp is restored into
    // _state.downloadedAt and force-installs the first REAL download.
    if (pending.version === SIMULATED_VERSION) {
      logger.log(`Discarding simulated pendingUpdate record (v${pending.version}) — the dev simulator never downloaded anything.`);
      omega.storage.set(`${STORAGE_KEY}.pendingUpdate`, null);
      return;
    }

    const currentVersion = autoUpdater._omega.getVersion();
    if (pending.version === currentVersion) {
      logger.log(`Pending update v${pending.version} appears to be applied — clearing flag.`);
      omega.storage.set(`${STORAGE_KEY}.pendingUpdate`, null);
      return;
    }

    autoUpdater._state.downloadedAt = pending.downloadedAt;
    autoUpdater._state.version      = pending.version;
    logger.log(`Pending update v${pending.version} carried from prior session (downloadedAt=${new Date(pending.downloadedAt).toISOString()})`);
    // The gate can't install HERE — electron-updater has no download this
    // session (installNow() requires state 'downloaded'). The startup check
    // (startupDelayMs) re-downloads; update-downloaded then enforces the gate
    // against the restored original downloadedAt.
  },

  _recordDownloadedAt(version) {
    // A simulated record must never reach the production key: its timestamp outlives the
    // QA session and seeds the first-download-wins timer, so a real download could be
    // force-installed on arrival. The in-memory stamp still happens, for the UI flow.
    if (autoUpdater._isSimulating()) {
      autoUpdater._state.downloadedAt = Date.now();
      logger.log(`Dev simulation — skipping the pendingUpdate write for v${version}.`);
      return;
    }

    const omega = autoUpdater._omega;
    if (!omega || !omega.storage) return;

    const existing = omega.storage.get(`${STORAGE_KEY}.pendingUpdate`);
    // FIRST download wins for the TIMER — but the stored version must track the
    // NEWEST download, or the clear-on-apply check (version === getVersion())
    // never matches after the install and the stale flag force-installs every
    // future download instantly, forever.
    if (existing && existing.downloadedAt) {
      logger.log(`pendingUpdate already recorded (v${existing.version} @ ${new Date(existing.downloadedAt).toISOString()}) — keeping existing timestamp.`);
      if (existing.version !== version) {
        omega.storage.set(`${STORAGE_KEY}.pendingUpdate`, { version, downloadedAt: existing.downloadedAt });
      }
      autoUpdater._state.downloadedAt = existing.downloadedAt;
      return;
    }
    const now = Date.now();
    omega.storage.set(`${STORAGE_KEY}.pendingUpdate`, { version, downloadedAt: now });
    autoUpdater._state.downloadedAt = now;
    logger.log(`Recorded pendingUpdate v${version} @ ${new Date(now).toISOString()}`);
  },

  _enforceMaxAgeGate() {
    const downloadedAt = autoUpdater._state.downloadedAt;
    if (!downloadedAt) return false;

    const age = Date.now() - downloadedAt;
    const max = autoUpdater._options.maxAgeMs;
    if (age < max) return false;

    logger.warn(`Pending update is ${Math.round(age / 86400000)}d old (>= ${Math.round(max / 86400000)}d) — forcing install.`);
    autoUpdater.installNow();
    return true;
  },

  // electron-updater wiring ────────────────────────────────────────────────────────

  _wireElectronUpdater() {
    let lib;
    try {
      lib = require('electron-updater').autoUpdater;
    } catch (e) {
      logger.warn(`electron-updater not available: ${e.message}`);
      return;
    }
    autoUpdater._library = lib;
    lib.autoDownload = autoUpdater._options.autoDownload !== false;

    lib.on('checking-for-update', () => autoUpdater._setState({ code: 'checking', error: null }));
    lib.on('update-available',    (info) => autoUpdater._setState({ code: 'available', version: info?.version, error: null }));
    lib.on('update-not-available', (info) => autoUpdater._setState({ code: 'not-available', version: info?.version, error: null }));
    lib.on('download-progress',   (p) => {
      const percent = Math.min(100, parseFloat(((p && p.percent) || 0).toFixed(2)) || 0);
      autoUpdater._setState({ code: 'downloading', percent });
    });
    lib.on('update-downloaded', (info) => {
      autoUpdater._recordDownloadedAt(info?.version);
      autoUpdater._setState({ code: 'downloaded', version: info?.version, percent: 100, error: null });
      // A pending update carried from a prior session keeps its ORIGINAL
      // downloadedAt (first-download-wins), so the 30-day gate can trip the
      // moment the startup re-download lands — installNow() only works from
      // the 'downloaded' state, which exists from this line on.
      autoUpdater._enforceMaxAgeGate();
    });
    lib.on('error', (e) => {
      const err = (e instanceof Error) ? e : new Error(String(e || 'Unknown auto-update error'));
      autoUpdater._setState({ code: 'error', error: { message: err.message } });
    });
  },

  // Dev simulation ─────────────────────────────────────────────────────────────────

  _wireDevSimulator() {
    autoUpdater._library = {
      checkForUpdates:  async (scenario) => autoUpdater._runDevSimulation(scenario),
      quitAndInstall:   () => logger.log('Dev simulator: quitAndInstall() called (no-op in dev).'),
      autoDownload:     autoUpdater._options.autoDownload !== false,
      on:               () => {},
    };
  },

  // `scenario` is the per-call override simulate() passes. The boot-time path (checkNow
  // while _isSimulating()) passes nothing and falls back to the OMEGA_DEV_UPDATE value
  // that put the updater in simulation mode to begin with, so that path is unchanged.
  _runDevSimulation(scenario) {
    if (autoUpdater._devSimulating) return;
    autoUpdater._devSimulating = true;

    const name = (scenario || updaterEnv.OMEGA_DEV_UPDATE || 'available').toLowerCase();
    const NEW_VERSION = SIMULATED_VERSION;

    autoUpdater._setState({ code: 'checking' });

    setTimeout(() => {
      if (name === 'unavailable') {
        autoUpdater._setState({ code: 'not-available', version: NEW_VERSION });
        autoUpdater._devSimulating = false;
        return;
      }
      if (name === 'error') {
        autoUpdater._setState({ code: 'error', error: { message: 'Simulated dev-update error' } });
        autoUpdater._devSimulating = false;
        return;
      }

      // 'available' → cascade through download progress → downloaded.
      autoUpdater._setState({ code: 'available', version: NEW_VERSION });

      let percent = 0;
      const tick = () => {
        percent = Math.min(100, percent + 25);
        autoUpdater._setState({ code: 'downloading', version: NEW_VERSION, percent });
        if (percent < 100) {
          autoUpdater._pendingTimers.push(setTimeout(tick, 400));
        } else {
          autoUpdater._pendingTimers.push(setTimeout(() => {
            autoUpdater._recordDownloadedAt(NEW_VERSION);
            autoUpdater._setState({ code: 'downloaded', version: NEW_VERSION, percent: 100 });
            autoUpdater._devSimulating = false;
          }, 400));
        }
      };
      autoUpdater._pendingTimers.push(setTimeout(tick, 400));
    }, 400);
  },
};

module.exports = autoUpdater;
