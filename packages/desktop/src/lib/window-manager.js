// Window manager: named-window registry over BrowserWindow. The options, their defaults and
// the bounds persistence: docs/desktop/windows.md.
//
// @omega.js/desktop NEVER auto-creates a window: the consumer's main.js calls
// `omega.windows.create('main')` when it wants UI, which a menubar app may put off for
// good. An option resolves framework default, then config `windows.<name>`, then call site.

const path = require('path');
const appRoot = require('../utils/app-root.js');
const LoggerLite = require('./logger-lite.js');
const externalLinks = require('./_external-links.js');
const { holdsBack } = require('./_holds-back.js');
const { mergeValue } = require('@omega.js/config/merge');
const { TITLE_BAR_MODES, titleBarArg, windowsOverlay } = require('./_title-bar.js');

const logger = new LoggerLite('window-manager');

const SAVE_DEBOUNCE_MS = 250;

const windowManager = {
  SAVE_DEBOUNCE_MS,
  _initialized: false,
  _omega:       null,
  _windows:     {}, // name -> BrowserWindow
  _saveTimers:  {}, // name -> debounce timer
  _isAsking:    false, // a quit waits for its question
  _electron:    null,

  initialize(omega) {
    windowManager._omega = omega;
    windowManager._initialized = true;

    windowManager._electron = require('electron');

    // Quit when all windows close on win/linux. macOS is sticky (apps stay running).
    // Through omega.quit(), so a last window closed inside a second-instance handler
    // still waits for the forwarding duplicate to exit.
    if (process.platform !== 'darwin') {
      windowManager._electron.app.on('window-all-closed', () => {
        windowManager._omega.quit();
      });
    }

    windowManager._electron.app.on('before-quit', windowManager._askBeforeQuit);

    // macOS: a dock click or a double-click on the running app.
    if (process.platform === 'darwin') {
      windowManager._electron.app.on('activate', () => windowManager.surfaceMain('activate'));
    }

    logger.log('initialize');
  },

  // Public create() — canonical name. Accepts (name, overrides?) so consumers
  // can configure entirely from main.js without touching JSON. Falls through to
  // createNamed which does the heavy lifting.
  async create(name, overrides) {
    return windowManager.createNamed(name, windowManager._omega, overrides);
  },

  // Create or focus a named window. Args:
  //   name      — registry key + default view name + storage key for bounds.
  //   omega     : the omega instance (defaults to the one passed to initialize()).
  //   overrides — optional opts that take precedence over config.windows.<name>.
  async createNamed(name, omega, overrides) {
    omega = omega || windowManager._omega;
    overrides = overrides || {};

    // Single-instance dedup
    const existing = windowManager._windows[name];
    if (existing && !existing.isDestroyed()) {
      logger.log(`createNamed: focusing existing window "${name}"`);
      windowManager._surface(existing, name);
      if (!windowManager._isStealth()) {
        existing.focus();
      }
      return existing;
    }

    if (!windowManager._electron) {
      logger.warn(`createNamed: electron not available, cannot create "${name}"`);
      return null;
    }

    const { BrowserWindow } = windowManager._electron;

    // Resolve final per-window config: framework defaults < JSON config < call-site overrides.
    // Defaults are split: `main` gets a wider default + hideOnClose; everything else gets a
    // smaller default + close-actually-closes.
    const isMain = name === 'main';
    const defaults = isMain
      ? { width: 1024, height: 720, view: 'main', hideOnClose: true }
      : { width: 800,  height: 600, view: name,   hideOnClose: false };
    const jsonConfig = omega.config.windows?.[name] || {};
    const config = mergeValue(mergeValue(defaults, jsonConfig), overrides);

    logger.log(`createNamed: building "${name}" (show=${config.show !== false}, hideOnClose=${config.hideOnClose})`);

    const persistBounds = config.persistBounds !== false;
    const htmlPath = windowManager.viewFile(config.view || name);

    // Resolve initial bounds: saved bounds (if any + valid + persistBounds enabled)
    // override config defaults. `x` and `y` are passed through from config when set
    // (so call-site overrides like `{ x: 100, y: 100 }` actually take effect).
    const defaultBounds = {
      width:  config.width  || 1024,
      height: config.height || 720,
    };
    if (typeof config.x === 'number') defaultBounds.x = config.x;
    if (typeof config.y === 'number') defaultBounds.y = config.y;
    const savedBounds = persistBounds ? windowManager._loadBounds(name, omega) : null;
    const bounds = savedBounds
      ? windowManager._clampToDisplays(savedBounds)
      : defaultBounds;

    // skipTaskbar is per-window now. The old startup-mode 'tray-only' has been folded
    // into 'hidden' (LSUIElement on macOS) — visibility in the dock is handled by the
    // Info.plist flag, not by skipTaskbar on individual windows.
    const skipTaskbar = config.skipTaskbar === true;

    // titleBar 'inset' (the default): traffic lights inset on mac, the OS's own overlay
    // buttons on Windows, a native frame on Linux. 'native' is a full system frame
    // everywhere, and its page draws no omega strip (docs/desktop/windows.md § Inset titlebar).
    const titleBarMode = config.titleBar || 'inset';
    if (!TITLE_BAR_MODES.includes(titleBarMode)) {
      throw new Error(`windows.${name}.titleBar is "${titleBarMode}": it is 'inset' or 'native'`);
    }
    const isMac        = process.platform === 'darwin';
    const isWin        = process.platform === 'win32';

    const titleBarOpts = {};
    if (titleBarMode === 'inset') {
      if (isMac) {
        titleBarOpts.titleBarStyle = 'hiddenInset';
        // Custom traffic-light position (e.g. centered inside a floating chrome
        // panel) — config.windows.<name>.trafficLightPosition = { x, y }.
        if (config.trafficLightPosition) {
          titleBarOpts.trafficLightPosition = config.trafficLightPosition;
        }
      } else if (isWin) {
        titleBarOpts.titleBarStyle    = 'hidden';
        titleBarOpts.titleBarOverlay  = windowsOverlay(config);
      }
      // Linux → native frame, no override.
    }

    const winOpts = {
      width:  bounds.width,
      height: bounds.height,
      minWidth:  config.minWidth  || 400,
      minHeight: config.minHeight || 300,
      show: false, // flicker prevention — show on ready-to-show
      // Tray-only apps suppress all taskbar/dock representation for their windows.
      skipTaskbar,
      title: config.title || omega.config.app?.productName || name,
      backgroundColor: config.backgroundColor || '#ffffff',
      ...titleBarOpts,
      webPreferences: {
        ...windowManager.pagePreferences(),
        // The preload reads its mode back to stamp `<html data-title-bar>`.
        additionalArguments: [titleBarArg(titleBarMode)],
      },
    };

    if (typeof bounds.x === 'number' && typeof bounds.y === 'number') {
      winOpts.x = bounds.x;
      winOpts.y = bounds.y;
    }

    const win = new BrowserWindow(winOpts);

    windowManager._windows[name] = win;

    // Restore maximized/fullscreen state if it was saved.
    if (persistBounds && savedBounds) {
      if (savedBounds.maximized) win.maximize();
      if (savedBounds.fullscreen) win.setFullScreen(true);
    }

    // Attach the context-menu listener so right-click works in this window.
    omega.contextMenu.attach(win.webContents);

    // An outside link opens in the system browser, never in this window.
    externalLinks.attach(win.webContents, path.join(appRoot(), 'dist'), omega);

    // ALL event listeners must attach BEFORE `await loadFile()` below: code that reads the
    // registry during the load would else get a window with no close/resize listeners.

    // Show when ready (unless config says otherwise). Until then surfaceMain() waits too.
    win._emUndrawn = true;
    win.once('ready-to-show', () => {
      win._emUndrawn = false;
      if (config.show !== false) {
        logger.log(`window "${name}": ready-to-show — surfacing`);
        windowManager._surface(win, name);
      } else {
        logger.log(`window "${name}": ready-to-show — staying invisible (show:false at create)`);
      }
    });

    // Visibility lifecycle — high-signal for debugging hidden-mode + hide-on-close.
    win.on('show', () => logger.log(`window "${name}": show event`));
    win.on('hide', () => logger.log(`window "${name}": hide event`));
    win.on('focus', () => logger.log(`window "${name}": focus event`));
    win.on('minimize', () => logger.log(`window "${name}": minimize event`));
    win.on('restore', () => logger.log(`window "${name}": restore event`));
    win.on('closed', () => logger.log(`window "${name}": closed (destroyed)`));

    // Bounds persistence — save on resize/move/maximize/unmaximize/enter|leave-fullscreen.
    if (persistBounds) {
      const saveDebounced = () => windowManager._scheduleSave(name);
      win.on('resize', saveDebounced);
      win.on('move',   saveDebounced);
      win.on('maximize',          saveDebounced);
      win.on('unmaximize',        saveDebounced);
      win.on('enter-full-screen', saveDebounced);
      win.on('leave-full-screen', saveDebounced);
      // Also flush on close so the final state lands even if a debounce is pending.
      win.on('close', () => windowManager._saveBoundsNow(name));
    }

    // With hideOnClose the X hides the window. Three flags let a close event REALLY close:
    // `omega._allowQuit` (a forced quit, the auto-updater), `omega._isQuitting` (every quit
    // path Electron knows) and `win._emForceClose` (this one window). Who sets each:
    // docs/desktop/windows.md § Hide-on-close.
    const hideOnClose = config.hideOnClose === true;

    win.on('close', (event) => {
      const allowQuit  = omega._allowQuit  === true;
      const isQuitting = omega._isQuitting === true;
      const force      = win._emForceClose === true;

      if (hideOnClose && !allowQuit && !isQuitting && !force) {
        event.preventDefault();
        logger.log(`window "${name}": close intercepted (hide-on-close) — hiding instead`);
        win.hide();
      } else {
        logger.log(`window "${name}": close allowed (hideOnClose=${hideOnClose}, allowQuit=${allowQuit}, isQuitting=${isQuitting}, force=${force})`);
      }
    });

    // A page holds itself back over a form somebody typed in. A browser asks the person then,
    // and Electron leaves the asking to the app: with no answer the window just stays.
    win.webContents.on('will-prevent-unload', (event) => {
      if (win._emMayLeave || windowManager._mayLeave(win)) {
        event.preventDefault();
      }
    });

    // LSUIElement apps (startup.mode='hidden'): hiding the last visible window —
    // hide-on-close X, windows.hide(), any consumer hide() — drops the dock icon
    // again so the app returns to its fully-invisible posture. Inverse of the
    // dock.show() that surfacing performed. See _maybeRehideDock.
    win.on('hide', () => windowManager._maybeRehideDock());

    // Cleanup on real close
    win.on('closed', () => {
      delete windowManager._windows[name];
      if (windowManager._saveTimers[name]) {
        clearTimeout(windowManager._saveTimers[name]);
        delete windowManager._saveTimers[name];
      }
    });

    /* @dev-only:start */
    // The DEV panel goes on the app's main window, in a development run alone
    if (isMain && omega.isDevelopment()) {
      omega.devPalette.attach(win);
    }
    /* @dev-only:end */

    // Load the HTML *after* all listeners are attached, so the window is fully observable
    // by the time loadFile completes. This also means createNamed's returned promise
    // resolves with a fully-wired window, which is what consumers + tests expect.
    try {
      await win.loadFile(htmlPath);
      logger.log(`createNamed: loaded ${htmlPath} for "${name}"`);
    } catch (e) {
      logger.error(`createNamed: failed to load ${htmlPath}`, e);
    }

    return win;
  },

  // A quit closes every window at once, so its question comes before the first one goes: "Stay",
  // said once, leaves the whole app as it was. The quit is stopped meanwhile, and asked for
  // again once nobody stays, which sends `before-quit` a second time.
  async _askBeforeQuit(event) {
    const omega = windowManager._omega;
    const windows = windowManager.list().map((name) => windowManager._windows[name]);

    if (omega._isQuitResumed || omega._allowQuit === true || windowManager._isStealth() || windows.length === 0) {
      return;
    }

    event.preventDefault();

    // Asked to quit once more while the pages are being asked
    if (windowManager._isAsking) {
      return;
    }

    windowManager._isAsking = true;
    try {
      if (!(await windowManager._mayAllLeave(windows))) return;
    } finally {
      windowManager._isAsking = false;
    }

    omega._isQuitResumed = true;
    windowManager._electron.app.quit();
    omega._isQuitResumed = false;
  },

  // The question for each window whose page holds itself back, until somebody stays
  async _mayAllLeave(windows) {
    const answers = await Promise.all(windows.map((win) => holdsBack(win.webContents)));
    const holding = windows.filter((win, index) => answers[index] && !win.isDestroyed());
    const putBacks = [];

    for (const win of holding) {
      const putBack = windowManager._bringUp(win);

      if (!windowManager._mayLeave(win)) {
        // The one they stay in stays up. Those brought up before it go back to where they were
        putBacks.forEach((each) => each());
        return false;
      }

      putBacks.push(putBack);
    }

    // Each says so once more as it really closes, and nobody is asked twice
    holding.forEach((win) => { win._emMayLeave = true; });
    return true;
  },

  // Bring a window up to be looked at, hidden or minimized. Answers what puts it back.
  _bringUp(win) {
    const wasMinimized = win.isMinimized();
    const wasVisible = win.isVisible();

    if (wasMinimized) win.restore();
    if (!win.isVisible()) windowManager._surface(win, 'asked about');
    win.focus();

    return () => {
      if (wasMinimized) win.minimize();
      else if (!wasVisible) win.hide();
    };
  },

  // Whether a window whose page holds itself back may go all the same: what the person says.
  // Nobody is asked on a forced quit, nor in a test run nobody sees. "Stay" calls off the quit
  // or the forced close it came from, so the next X of a hide-on-close window hides it again.
  _mayLeave(win) {
    const omega = windowManager._omega;

    if (omega._allowQuit === true || windowManager._isStealth()) {
      return true;
    }

    // Nobody can answer for text they do not see
    windowManager._bringUp(win);

    const answer = windowManager._electron.dialog.showMessageBoxSync(win, {
      type:      'question',
      buttons:   ['Stay', 'Leave'],
      defaultId: 0,
      cancelId:  0,
      message:   'Leave without saving?',
      detail:    'What you typed in this window is not saved.',
    });

    if (answer === 1) {
      return true;
    }

    omega._isQuitting  = false;
    win._emForceClose = false;
    return false;
  },

  // The file of a view's page. Built outputs live under dist/, where the gulp pipeline
  // makes them, and every page of the app loads from there.
  viewFile(view) {
    return path.join(appRoot(), 'dist', 'views', view, 'index.html');
  },

  // What each page of the app runs with, a window's or a view's
  pagePreferences() {
    return {
      preload: path.join(appRoot(), 'dist', 'preload.bundle.js'),
      contextIsolation: true,
      sandbox: false, // preload uses require()
      nodeIntegration: false,
      devTools: true,
    };
  },

  // Bounds persistence ──────────────────────────────────────────────────────────

  _scheduleSave(name) {
    if (windowManager._saveTimers[name]) {
      clearTimeout(windowManager._saveTimers[name]);
    }
    windowManager._saveTimers[name] = setTimeout(() => {
      delete windowManager._saveTimers[name];
      windowManager._saveBoundsNow(name);
    }, SAVE_DEBOUNCE_MS);
  },

  _saveBoundsNow(name) {
    const win = windowManager._windows[name];
    if (!win || win.isDestroyed()) return;

    const storage = windowManager._omega.storage;

    // Use getNormalBounds when maximized/fullscreen so we restore to the underlying size on next launch.
    const isMaximized  = win.isMaximized();
    const isFullScreen = win.isFullScreen();
    const rawBounds = (isMaximized || isFullScreen)
      ? win.getNormalBounds()
      : win.getBounds();

    const bounds = {
      x:      rawBounds.x,
      y:      rawBounds.y,
      width:  rawBounds.width,
      height: rawBounds.height,
      maximized:  isMaximized,
      fullscreen: isFullScreen,
    };

    storage.set(`windows.${name}.bounds`, bounds);
  },

  _loadBounds(name, omega) {
    const storage = (omega || windowManager._omega).storage;

    const saved = storage.get(`windows.${name}.bounds`);
    if (!saved || typeof saved !== 'object') return null;
    if (typeof saved.width !== 'number' || typeof saved.height !== 'number') return null;
    if (saved.width < 100 || saved.height < 100) return null; // sanity floor

    return saved;
  },

  // Keep the window on a real display. If saved bounds put the top-left off-screen
  // (monitor unplugged, resolution changed), discard the position and just keep the size.
  _clampToDisplays(bounds) {
    const out = { ...bounds };

    if (typeof out.x !== 'number' || typeof out.y !== 'number') {
      return out;
    }

    const displays = windowManager._electron.screen.getAllDisplays();
    const onScreen = displays.some((d) => {
      const wa = d.workArea;
      // Require at least 100x50px of overlap with this display so a barely-visible window doesn't pass.
      const overlapX = Math.max(0, Math.min(out.x + out.width,  wa.x + wa.width)  - Math.max(out.x, wa.x));
      const overlapY = Math.max(0, Math.min(out.y + out.height, wa.y + wa.height) - Math.max(out.y, wa.y));
      return overlapX >= 100 && overlapY >= 50;
    });

    if (!onScreen) {
      delete out.x;
      delete out.y;
    }

    return out;
  },

  // Public API ──────────────────────────────────────────────────────────────────

  get(name) {
    const win = windowManager._windows[name];
    if (!win || win.isDestroyed()) {
      return null;
    }
    return win;
  },

  show(name) {
    const win = windowManager.get(name);
    if (!win) {
      logger.warn(`show: no window named "${name}"`);
      return;
    }
    logger.log(`show("${name}") — visible=${win.isVisible()} → showing`);
    windowManager._surface(win, name);
    if (!windowManager._isStealth()) {
      win.focus();
    }
  },

  // The person asked for the app (a link, a second launch, a dock click), so `main` comes
  // up, from hidden or minimized. Show only, NEVER create: a hidden launch registered it
  // with `show: false`. One that has not drawn its page yet comes up once it has.
  surfaceMain(reason) {
    const main = windowManager.get('main');
    if (!main) {
      logger.log(`${reason}: no main window in registry; ignoring. (consumer should call windows.create('main', { show: false }) at boot to enable hidden-mode reopen)`);
      return;
    }

    if (main._emUndrawn) {
      logger.log(`${reason}: main comes up once it has drawn its page`);
      main.once('ready-to-show', () => windowManager.show('main'));
      return;
    }

    logger.log(`${reason}: surfacing main (visible=${main.isVisible()}, minimized=${main.isMinimized()})`);
    if (main.isMinimized()) main.restore();
    windowManager.show('main');
  },

  // ── Test stealth ──────────────────────────────────────────────────────────
  // In a test run windows surface INVISIBLY, so the developer keeps the keyboard; the
  // recipe and why it is never hide(): utils/stealth-window.js. OMEGA_TEST_SHOW=1 shows
  // them. main.js suppresses the app-level activation under the same predicate.
  _isStealth() {
    return require('../utils/test-stealth.js')(windowManager._omega);
  },

  // Surface a window: normal show (+ dock) — or stealth-show in Testing mode.
  // The stealth recipe itself lives in utils/stealth-window.js (shared with
  // main.js's browser-window-created hook, which covers RAW windows).
  _surface(win, name) {
    if (windowManager._isStealth()) {
      logger.log(`window "${name}": surfacing STEALTH (testing) — inactive, opacity 0, click-through (OMEGA_TEST_SHOW=1 to watch)`);
      require('../utils/stealth-window.js').applyStealth(win);
      win.showInactive();
      return;
    }
    windowManager._ensureDockVisible();
    win.show();
  },

  // Internal: make the macOS dock icon appear if it's currently hidden (LSUIElement
  // mode). No-op on Windows/Linux. Idempotent. Called automatically by show()/create()
  // whenever we surface a window — apps that ship with LSUIElement=true (mode='hidden')
  // are completely invisible until UI is requested, then dock + window appear together.
  _ensureDockVisible() {
    if (process.platform !== 'darwin') return;
    const { dock } = windowManager._electron.app;
    if (dock.isVisible()) {
      logger.log('_ensureDockVisible — dock already visible');
      return;
    }
    logger.log('_ensureDockVisible — calling dock.show()');
    dock.show();
  },

  // Inverse of _ensureDockVisible, for startup.mode='hidden' apps on macOS only: when the
  // LAST visible window hides, the dock icon (and the Cmd+Tab entry) goes with it. Quit
  // paths are left alone.
  _maybeRehideDock() {
    if (process.platform !== 'darwin') return;
    const omega = windowManager._omega;
    if (omega.startup.getMode() !== 'hidden') return;
    if (omega._isQuitting === true) return;

    const anyVisible = Object.values(windowManager._windows)
      .some((win) => !win.isDestroyed() && win.isVisible());
    if (anyVisible) return;

    const { dock } = windowManager._electron.app;
    if (!dock.isVisible()) return;
    logger.log('_maybeRehideDock — last visible window hidden; dock.hide() (startup.mode=hidden)');
    dock.hide();
  },

  hide(name) {
    const win = windowManager.get(name);
    if (!win) return;
    win.hide();
  },

  close(name) {
    const win = windowManager.get(name);
    if (!win) return;
    win._emForceClose = true;
    win.close();
  },

  // List all currently-open named windows
  list() {
    return Object.keys(windowManager._windows).filter((name) => {
      const w = windowManager._windows[name];
      return w && !w.isDestroyed();
    });
  },
};

module.exports = windowManager;
