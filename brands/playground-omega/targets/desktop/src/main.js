/**
 * Surface: the main-process entry (one require, one initialize)
 * Doc: node_modules/@omega.js/manager/docs/desktop/boot-sequence.md
 *
 * Config is auto-loaded from config/omega.json5 (resolved for the desktop
 * target). The notes feature's main-process half lives in ./lib/notes.js.
 */
const omega = require('@omega.js/desktop/main');
const notes = require('./lib/notes.js');

omega.initialize()
  .then(() => {
    const { logger, ipc, storage, windows, tray, menu, contextMenu, deepLink, autoUpdater, auth, appState, sentry, startup } = omega;

    // ─── 0. The notes feature ────────────────────────────────────────────────────
    // Its ipc channels, its auth listener (a sign-out clears the count) and the
    // <brand.id>://notes deep link. Wired before the window exists, so its renderer
    // finds every channel.
    notes.initialize(omega);

    // ─── 1. Create the main window ───────────────────────────────────────────────
    // Always create `main`: @omega.js/desktop surfaces UI through it when the user
    // double-clicks the dock icon or relaunches the app. In a hidden launch, `show: false`
    // registers it invisible until something calls `windows.show('main')`.
    windows.create('main', { show: !startup.isLaunchHidden() });

    // Hidden launches surface UI on demand. Example: a tray click that shows the window:
    //
    //   tray.update('open', { click: () => windows.show('main') });

    // Every create() option and its default:
    // node_modules/@omega.js/manager/docs/desktop/windows.md

    // Secondary windows: the defaults are 800x600 and hideOnClose:false.
    //   windows.create('settings');                                  // baked defaults
    //   windows.create('about', { width: 480, height: 360 });        // override at call site

    // ─── 2. Wire up your custom logic ────────────────────────────────────────────

    // Deep links: handle custom routes from <brand-id>://your-route URLs.
    //   deepLink.on('settings/open', () => windows.create('settings'));
    //   deepLink.on('checkout/success', ({ params }) => { /* params.session_id, etc. */ });

    // IPC handlers: respond to renderer requests.
    //   ipc.handle('my-app:get-data', async () => ({ ok: true, data: [] }));

    // Disable framework features you don't want (idempotent, safe pre/post-init):
    //   tray.disable();         // no tray icon
    //   menu.disable();         // no application menu
    //   contextMenu.disable();  // no right-click menus

    // Subscribe to auto-update status (renderer can also listen via window.desktop.autoUpdater):
    //   autoUpdater.onStatus((status) => logger.log('updater:', status.code));

    // First-launch detection / launch counter / crash recovery:
    //   if (appState.isFirstLaunch()) { /* welcome flow */ }
    //   logger.log(`launch #${appState.getLaunchCount()}`);

    logger.log('Main initialized!');
  });
