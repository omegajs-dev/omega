// Startup: two independent settings. `startup.mode` is how the app launches when the USER
// opens it, `startup.openAtLogin` what the OS does at login, with a mode of its own. Both
// in full: docs/desktop/startup.md.
//
// This lib never creates a window: it exposes the mode and the consumer's main.js decides.
// Linux has no standard login-launch signal, so a launch there counts as a user launch.

const { onUnlessOff } = require('@omega.js/config/env-when');
const { isPlainObject } = require('@omega.js/config/merge');
const { shownLink } = require('@omega.js/client/modules/shown-link.js');
const LoggerLite = require('./logger-lite.js');

const logger = new LoggerLite('startup');

const opensAtLogin = onUnlessOff('startup.openAtLogin.enabled');

// Valid startup modes. `tray-only` is now folded into `hidden` (they were always the
// same idea — LSUIElement on macOS — so we collapse to a single name).
const VALID_MODES = ['normal', 'hidden'];
const LOGIN_ARG   = '--omega-launched-at-login';   // marker for Windows + Linux login-launch detection

// The env keys the boot summary logs: the environment input, the login-item override,
// and the two a parent process leaks in (ELECTRON_RUN_AS_NODE turns Electron into Node)
const BOOT_ENV_KEYS = ['OMEGA_ENVIRONMENT', 'OMEGA_FORCE_LOGIN_ITEM', 'ELECTRON_RUN_AS_NODE', 'NODE_ENV'];

/**
 * An openAtLogin value: the object `{ enabled, mode }`, or `{}` when absent. A null
 * is "no value", so it reads as absent too.
 * @param {*} value - `config.startup.openAtLogin` unless it is `false` (off, which
 *   `_openAtLogin` answers itself), or a `setOpenAtLogin()` argument.
 * @returns {object} The object itself, or `{}`.
 * @throws {TypeError} On anything else, a boolean included.
 */
function readOpenAtLogin(value) {
  if (value === undefined || value === null) {
    return {};
  }
  if (!isPlainObject(value)) {
    throw new TypeError('config.startup.openAtLogin must be an object { enabled, mode }');
  }
  return value;
}

const startup = {
  _initialized: false,
  _omega:       null,
  _electron:    null,

  initialize(omega) {
    if (startup._initialized) {
      return;
    }

    startup._omega = omega;
    startup._electron = require('electron');

    const mode         = startup.getMode();
    const loginEnabled = startup._loginEnabled();
    const loginMode    = startup._loginMode();
    const isDev        = startup._isDev();

    // In dev, open-at-login is OFF whatever the config says, and any prior registration is
    // actively UNSET, or a stale dev binary launches at every login. Otherwise the OS flag
    // follows the config, with --omega-launched-at-login in the args because only macOS
    // says natively that it was a login launch.
    if (isDev) {
      startup._electron.app.setLoginItemSettings({
        openAtLogin:  false,
        openAsHidden: false,
        args:         [],
      });
    } else {
      startup._electron.app.setLoginItemSettings({
        openAtLogin:  loginEnabled,
        openAsHidden: loginMode === 'hidden',
        args:         loginEnabled ? [LOGIN_ARG] : [],
      });
    }

    // Boot summary — RAW inputs (what the OS/shell gave us) + RESOLVED values (what @omega.js/desktop
    // decided to act on). Two parallel blocks so you can debug in either direction:
    //   "Why is @omega.js/desktop behaving like X?" → check resolved values
    //   "Why did @omega.js/desktop decide X?" → check raw inputs
    const macLogin = process.platform === 'darwin' ? startup._electron.app.getLoginItemSettings() : null;
    // The named knobs that steer this boot, never a prefix: OMEGA_* also names secrets
    const bootEnv = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => BOOT_ENV_KEYS.includes(k))
    );
    const launchedAtLogin = startup.wasLaunchedAtLogin();
    const launchedAtLoginVia = startup._launchedAtLoginVia();
    const isHidden = startup.isLaunchHidden();

    logger.log('startup boot summary — RAW inputs:');
    logger.log(`  process.argv:            ${JSON.stringify(process.argv.slice(1).map((arg) => shownLink(arg)))}`);
    logger.log(`  process.platform:        ${process.platform}`);
    logger.log(`  process.arch:            ${process.arch}`);
    logger.log(`  app.isPackaged:          ${startup._electron.app.isPackaged}`);
    logger.log(`  app.getLoginItemSettings(): ${macLogin ? JSON.stringify(macLogin) : '(not macOS)'}`);
    logger.log(`  boot env:                ${JSON.stringify(bootEnv)}`);

    logger.log('startup boot summary — RESOLVED values:');
    logger.log(`  config.startup.mode:     ${mode}`);
    logger.log(`  config.startup.openAtLogin: ${isDev ? 'OFF (dev — config ignored)' : `{enabled:${loginEnabled}, mode:${loginMode}}`}`);
    logger.log(`  isDev:                   ${isDev}`);
    logger.log(`  hasLoginArg:             ${process.argv.includes(LOGIN_ARG)}`);
    logger.log(`  wasLaunchedAtLogin():    ${launchedAtLogin}${launchedAtLogin ? ` (via ${launchedAtLoginVia})` : ''}`);
    logger.log(`  isLaunchHidden():        ${isHidden}`);
    startup._initialized = true;
  },

  // Internal: report HOW we determined this launch was at login. Used by initialize logging
  // to distinguish "fake login via --omega-launched-at-login flag" from "real macOS at-login".
  _launchedAtLoginVia() {
    if (process.argv.includes(LOGIN_ARG)) return 'argv-flag';
    if (process.platform === 'darwin' && startup._electron.app.getLoginItemSettings().wasOpenedAtLogin) {
      return 'macos-wasOpenedAtLogin';
    }
    return 'none';
  },

  // Should we suppress login-item changes? Suppressed in any non-production run (dev OR
  // testing) so we never touch the real user's OS login items outside a packaged build.
  // OMEGA_FORCE_LOGIN_ITEM=1 bypasses the guard so you can intentionally exercise the flow.
  _isDev() {
    if (process.env.OMEGA_FORCE_LOGIN_ITEM === '1') return false;
    return !startup._omega.isProduction();
  },

  // Returns the resolved user-launch mode, defaulting to 'normal' for unknown values.
  getMode() {
    const raw = startup._omega.config.startup?.mode || 'normal';
    return VALID_MODES.includes(raw) ? raw : 'normal';
  },

  // The openAtLogin block, `{}` when absent or `false`: a switched-off block names no
  // mode. `_loginEnabled` defaults to true (apps open at login by default);
  // `_loginMode` defaults to 'hidden'.
  _openAtLogin() {
    const value = startup._omega.config.startup?.openAtLogin;
    return value === false ? {} : readOpenAtLogin(value);
  },

  _loginEnabled() {
    return opensAtLogin(startup._omega.config);
  },

  _loginMode() {
    const { mode } = startup._openAtLogin();
    return VALID_MODES.includes(mode) ? mode : 'hidden';
  },

  // True if this launch is hidden — combines user-launch mode (always honored) with
  // login-launch mode (only honored when the app was launched at login). Consumers can
  // read this to decide whether to call omega.windows.create() during boot.
  isLaunchHidden() {
    if (startup.getMode() === 'hidden') return true;
    if (startup.wasLaunchedAtLogin() && startup._loginMode() === 'hidden') return true;
    return false;
  },

  // Did the OS launch us at login (vs the user opening the app directly)?
  // macOS: getLoginItemSettings().wasOpenedAtLogin.
  // Windows/Linux: we registered with LOGIN_ARG, look for it in argv.
  wasLaunchedAtLogin() {
    if (process.argv.includes(LOGIN_ARG)) return true;
    if (process.platform === 'darwin') {
      return Boolean(startup._electron.app.getLoginItemSettings().wasOpenedAtLogin);
    }
    return false;
  },

  // Apply the runtime side of the mode (dock.hide for macOS). Called from main.js
  // BEFORE whenReady so the dock animation is suppressed as early as JS allows.
  // Note: in packaged tray-only builds the plist already prevents the dock entry,
  // so this call is a no-op there. In dev or hidden mode it shaves the visible time.
  applyEarly() {
    if (!startup._electron) return;
    if (process.platform !== 'darwin') return;
    if (!startup.isLaunchHidden()) return;

    startup._electron.app.dock.hide();
  },

  // Public mutators

  // Toggle the OS open-at-login flag: an object { enabled, mode }, or nothing for
  // enabled in the configured mode. Persists via setLoginItemSettings; does not mutate config.
  // No-op in dev (no packaged build = no point registering electron.app for login-launch).
  setOpenAtLogin(input) {
    const { enabled: wanted, mode: asked } = readOpenAtLogin(input);

    if (startup._isDev()) {
      logger.log('setOpenAtLogin ignored, running in dev mode (set OMEGA_FORCE_LOGIN_ITEM=1 to override)');
      return;
    }

    const enabled      = wanted !== false;
    const mode         = VALID_MODES.includes(asked) ? asked : startup._loginMode();
    const openAsHidden = mode === 'hidden';

    startup._electron.app.setLoginItemSettings({
      openAtLogin:  enabled,
      openAsHidden,
      args:         enabled ? [LOGIN_ARG] : [],
    });
    logger.log(`setOpenAtLogin → enabled=${enabled} openAsHidden=${openAsHidden}`);
  },

  // Read the current OS open-at-login state (may differ from config if user changed it
  // via System Settings; useful for keeping a settings UI in sync).
  isOpenAtLogin() {
    return Boolean(startup._electron.app.getLoginItemSettings().openAtLogin);
  },
};

module.exports = startup;
