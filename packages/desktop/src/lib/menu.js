// Menu: the file-based application menu. The consumer's src/integrations/menu/index.js
// is an ES module whose default export runs once at boot as ({ omega, menu, defaults }).
// The builder, the id-path API, the default ids and disable(): docs/desktop/menu.md.

const path = require('path');
const fs   = require('fs');
const LoggerLite = require('./logger-lite.js');
const sanitizeURL = require('../utils/sanitize-url.js');
const { buildIdApi } = require('./_menu-mixin.js');

const logger = new LoggerLite('menu');

const menu = {
  _initialized: false,
  _omega:       null,
  _menu:        null,    // electron Menu instance (after _render)
  _items:       [],      // top-level descriptors
  _electron:    null,
  _definitionFn: null,

  initialize(omega) {
    if (menu._initialized) {
      return;
    }

    menu._omega = omega;

    if (menu._disabled) {
      logger.log('initialize — disabled via omega.menu.disable() called pre-init');
      menu._initialized = true;
      return;
    }

    menu._electron = require('electron');

    // Conventional path. No config knob — disable() at runtime if you don't want a menu.
    // appRoot resolves to project dir in dev and asar mount in packaged apps — both contain
    // src/integrations/* (electron-builder's `files: ['**/*']` packs the consumer's src/
    // into the asar), so the existsSync + require below works in both modes.
    const absPath = path.join(require('../utils/app-root.js')(), 'src', 'integrations', 'menu', 'index.js');

    if (fs.existsSync(absPath)) {
      const loadConsumerFile = require('../utils/load-consumer-file.js');
      menu._definitionFn = loadConsumerFile(absPath);
    } else {
      logger.log(`no menu definition at ${absPath} — using default template.`);
    }

    const builder = menu._buildBuilder();

    if (menu._definitionFn) {
      try {
        menu._definitionFn({ omega, menu: builder, defaults: menu._defaultTemplate() });
      } catch (e) {
        logger.error('menu definition fn threw:', e);
      }
    } else {
      // No file → ship the default template as a sensible baseline.
      menu._items = menu._defaultTemplate();
    }

    menu._render();

    // Reflect current auto-updater state into the menu item now that the menu exists.
    // (The auto-updater initializes before menu in the boot sequence, so its initial state
    // wasn't reflected in the menu yet.)
    if (omega.autoUpdater._updateMenuItem) {
      omega.autoUpdater._updateMenuItem();
    }

    logger.log(`initialize — top-level menus=${menu._items.length}`);
    menu._initialized = true;
  },

  // Builder exposed to the consumer's definition fn. Includes both construction helpers
  // (menu/append/useDefaults/clear) and the full id-path API (find/update/remove/insertX/etc.)
  // so consumers can mutate during definition, not just at runtime.
  _buildBuilder() {
    const idApi = buildIdApi({
      getItems: () => menu._items,
      // During definition the menu hasn't rendered yet — render is a no-op so we don't
      // double-render between definition mutations. Consumer's done-with-definition hook
      // (initialize) will render once at the end.
      render: () => {
        if (menu._initialized) menu._render();
      },
      logger,
    });

    return {
      menu:        (label, items) => { menu._items.push({ label, submenu: items || [] }); },
      append:      (item)         => { menu._items.push(item); },
      useDefaults: ()             => { menu._items = menu._defaultTemplate(); },
      clear:       ()             => { menu._items = []; },
      ...idApi,
    };
  },

  // Default template — platform-aware. macOS gets the standard app menu prepended.
  // Every item carries a stable path-id so consumers can target it. The set of items
  // is informed by the legacy @omega.js/desktop template (preferences, relaunch,
  // dev tools nested under view/developer, top-level development menu).
  _defaultTemplate() {
    const omega = menu._omega;
    const isMac        = process.platform === 'darwin';
    const productName  = omega.config.app?.productName || omega.config.brand.name;
    const brandUrl     = omega.config.brand.url || null;
    const brandName    = omega.config.brand.name;
    const isDev        = omega.isDevelopment();

    // @omega.js/desktop's built-in "Check for Updates..." item. Click defaults to invoking auto-updater
    // check; auto-updater hook updates label/enabled dynamically based on status.
    // ID is platform-dependent because the item lives under the App menu on macOS but the
    // Help menu on win/linux — same FUNCTION, different LOCATION → different id-path.
    const updateItem = (idPath) => ({
      id: idPath,
      label: 'Check for Updates...',
      click: () => {
        const status = omega.autoUpdater.getStatus();
        if (status.code === 'downloaded') omega.autoUpdater.installNow();
        else omega.autoUpdater.checkNow({ userInitiated: true });
      },
    });

    // Dev-only update-simulator triggers. Each one runs the auto-updater's synthetic
    // cascade for a single scenario, so update UX can be walked without cutting a
    // release. simulate() rejects on an unknown scenario and refuses outright in a
    // production build, so the result is logged either way.
    const simulateUpdateItem = (scenario, label) => ({
      id: `view/developer/simulate-update/${scenario}`,
      label,
      click: () => {
        omega.autoUpdater.simulate(scenario)
          .then((status) => logger.log(`simulate(${scenario}) → ${status.code}`))
          .catch((e) => logger.warn(`simulate(${scenario}) failed: ${e.message}`));
      },
    });

    // Preferences — visible:false by default so consumers can flip it on with one
    // line if they have a settings window. (Matches legacy.)
    const preferencesItem = {
      id: 'main/preferences',
      label: 'Preferences...',
      accelerator: 'CommandOrControl+,',
      visible: false,
      click: () => {
        omega.windows.show('settings');
      },
    };

    // Relaunch: restart the app, a real quit that asks first where typed text would go. With an
    // update downloaded it is that update's install, a forced quit that asks nobody.
    const relaunchItem = {
      id: 'main/relaunch',
      label: 'Relaunch',
      accelerator: isMac ? 'Command+Option+R' : 'Ctrl+Shift+W',
      click: () => omega.relaunch(),
    };

    const template = [];

    if (isMac) {
      template.push({
        id: 'main',
        label: productName,
        submenu: [
          { id: 'main/about', role: 'about' },
          updateItem('main/check-for-updates'),
          { type: 'separator' },
          preferencesItem,
          { type: 'separator' },
          { id: 'main/services',     role: 'services' },
          { type: 'separator' },
          { id: 'main/hide',         role: 'hide' },
          { id: 'main/hide-others',  role: 'hideOthers' },
          { id: 'main/show-all',     role: 'unhide' },
          { type: 'separator' },
          relaunchItem,
          { id: 'main/quit', role: 'quit' },
        ],
      });
    }

    template.push({
      id: 'file',
      label: 'File',
      submenu: isMac
        ? [{ id: 'file/close', role: 'close' }]
        : [
          // win/linux: preferences + relaunch live under File since there's no App menu.
          preferencesItem,
          { type: 'separator' },
          relaunchItem,
          { id: 'file/quit', role: 'quit' },
        ],
    });

    template.push({
      id: 'edit',
      label: 'Edit',
      submenu: [
        { id: 'edit/undo',  role: 'undo' },
        { id: 'edit/redo',  role: 'redo' },
        { type: 'separator' },
        { id: 'edit/cut',   role: 'cut' },
        { id: 'edit/copy',  role: 'copy' },
        { id: 'edit/paste', role: 'paste' },
        ...(isMac ? [
          { id: 'edit/paste-and-match-style', role: 'pasteAndMatchStyle' },
          { id: 'edit/delete',                role: 'delete' },
          { id: 'edit/select-all',            role: 'selectAll' },
        ] : [
          { id: 'edit/delete',     role: 'delete' },
          { type: 'separator' },
          { id: 'edit/select-all', role: 'selectAll' },
        ]),
      ],
    });

    // View — basic items always; dev tools nested under view/developer (dev-only).
    const viewSubmenu = [
      { id: 'view/reload',           role: 'reload' },
      { id: 'view/reset-zoom',       role: 'resetZoom' },
      { id: 'view/zoom-in',          role: 'zoomIn' },
      { id: 'view/zoom-out',         role: 'zoomOut' },
      { type: 'separator' },
      { id: 'view/toggle-fullscreen', role: 'togglefullscreen' },
    ];
    if (isDev) {
      viewSubmenu.push({ type: 'separator' });
      viewSubmenu.push({
        id: 'view/developer',
        label: 'Developer',
        submenu: [
          { id: 'view/developer/toggle-devtools',   role: 'toggleDevTools' },
          { id: 'view/developer/inspect-elements', label: 'Inspect Element', accelerator: isMac ? 'Command+Shift+C' : 'Ctrl+Shift+C',
            click: (item, win) => {
              if (win?.webContents) win.webContents.inspectElement(0, 0);
            },
          },
          { id: 'view/developer/force-reload',     role: 'forceReload' },
          { type: 'separator' },
          {
            id: 'view/developer/simulate-update',
            label: 'Simulate update',
            submenu: [
              simulateUpdateItem('available',   'Update available'),
              simulateUpdateItem('unavailable', 'No update available'),
              simulateUpdateItem('error',       'Update error'),
            ],
          },
        ],
      });
    }
    template.push({ id: 'view', label: 'View', submenu: viewSubmenu });

    template.push({
      id: 'window',
      label: 'Window',
      submenu: isMac ? [
        { id: 'window/minimize', role: 'minimize' },
        { id: 'window/zoom',     role: 'zoom' },
        { type: 'separator' },
        { id: 'window/front',    role: 'front' },
      ] : [
        { id: 'window/minimize', role: 'minimize' },
        { id: 'window/close',    role: 'close' },
      ],
    });

    // Help menu — exists on all platforms. On win/linux it carries the updater item;
    // on mac it's optional content only (updater is under App menu). Adds a Visit Website
    // entry when brand.url is configured (mirrors legacy `help/website`).
    const helpSubmenu = [];
    if (!isMac) helpSubmenu.push(updateItem('help/check-for-updates'));
    if (brandUrl) {
      helpSubmenu.push({
        id: 'help/website',
        label: `${brandName} Home`,
        click: () => {
          const { shell } = require('electron');
          // Route through getWebsiteUrl() so dev runs open localhost:4000 instead
          // of punching out to the live brand site.
          const safe = sanitizeURL(omega.getWebsiteUrl());
          if (safe) shell.openExternal(safe);
        },
      });
    }
    if (helpSubmenu.length > 0) {
      template.push({ id: 'help', label: 'Help', role: 'help', submenu: helpSubmenu });
    }

    // Development — top-level menu, dev mode only. Mirrors legacy with FS shortcuts
    // for inspecting where the app, user data, logs, and update cache live.
    if (isDev) {
      template.push({
        id: 'development',
        label: 'Development',
        submenu: [
          {
            id: 'development/open-exe-folder',
            label: 'Open exe folder',
            click: () => {
              const { app, shell } = require('electron');
              shell.showItemInFolder(app.getPath('exe'));
            },
          },
          {
            id: 'development/open-user-data',
            label: 'Open user data folder',
            click: () => {
              const { app, shell } = require('electron');
              shell.openPath(app.getPath('userData'));
            },
          },
          {
            id: 'development/open-logs',
            label: 'Open logs folder',
            click: () => {
              const { app, shell } = require('electron');
              shell.openPath(app.getPath('logs'));
            },
          },
          {
            id: 'development/open-app-config',
            label: 'Open app config folder',
            click: () => {
              const { app, shell } = require('electron');
              shell.openPath(app.getPath('appData'));
            },
          },
          { type: 'separator' },
          {
            id: 'development/test-error',
            label: 'Throw test error',
            click: () => {
              setTimeout(() => { throw new Error('@omega.js/desktop test error (development menu)'); }, 0);
            },
          },
        ],
      });
    }

    return template;
  },

  // Render or re-render the application menu from the current item list.
  _render() {
    if (!menu._electron) return;

    const { Menu } = menu._electron;
    if (!Menu) {
      logger.warn('Menu not available in this electron build.');
      return;
    }

    const template = menu._items.map((item) => menu._resolveItem(item));
    menu._menu = Menu.buildFromTemplate(template);
    Menu.setApplicationMenu(menu._menu);
  },

  // Resolve a raw descriptor into MenuItemConstructorOptions.
  // Functions for label / enabled / visible / checked are evaluated now.
  _resolveItem(item) {
    if (item.type === 'separator') {
      return { type: 'separator' };
    }

    const out = { ...item };

    if (typeof item.label === 'function') {
      try { out.label = String(item.label()); }
      catch (e) { logger.error('item.label() threw:', e); out.label = ''; }
    }
    if (typeof item.enabled === 'function') {
      try { out.enabled = Boolean(item.enabled()); } catch (e) { out.enabled = true; }
    }
    if (typeof item.visible === 'function') {
      try { out.visible = Boolean(item.visible()); } catch (e) { out.visible = true; }
    }
    if (typeof item.checked === 'function') {
      try { out.checked = Boolean(item.checked()); } catch (e) { out.checked = false; }
    }

    if (Array.isArray(item.submenu)) {
      out.submenu = item.submenu.map((sub) => menu._resolveItem(sub));
    }

    if (typeof item.click === 'function') {
      out.click = (menuItem, browserWindow, event) => {
        try { item.click(menuItem, browserWindow, event); }
        catch (e) { logger.error('item.click handler threw:', e); }
      };
    }

    return out;
  },

  // Public runtime API ---------------------------------------------------------

  refresh() {
    menu._render();
  },

  define(fn) {
    if (typeof fn !== 'function') {
      throw new Error('menu.define: fn must be a function');
    }
    menu._items = [];
    fn({ omega: menu._omega, menu: menu._buildBuilder(), defaults: menu._defaultTemplate() });
    menu._render();
  },

  // Inspection
  getItems()    { return menu._items.slice(); },
  isRendered()  { return Boolean(menu._menu); },
  getMenu()     { return menu._menu; },

  // Tear down (used by tests + by `disable()`).
  destroy() {
    menu._items = [];
    menu._menu = null;
    if (menu._electron) {
      menu._electron.Menu.setApplicationMenu(null);
    }
  },

  // Disable the application menu entirely. Idempotent. Safe pre- or post-init:
  //   - Pre-init: marks the lib as disabled, initialize() short-circuits.
  //   - Post-init: clears items + Menu.setApplicationMenu(null).
  // On Windows/Linux this also hides the menu bar (no menu set → no bar).
  disable() {
    menu._disabled = true;
    menu._definitionFn = null;
    if (menu._initialized) {
      menu.destroy();
      logger.log('disabled at runtime — application menu cleared');
    }
  },

  isDisabled() { return Boolean(menu._disabled); },
};

// Mix the id-path API directly onto the singleton so `omega.menu.update(...)` works at runtime.
Object.assign(menu, buildIdApi({
  getItems: () => menu._items,
  render:   () => menu._render(),
  logger,
}));

module.exports = menu;
