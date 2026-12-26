// The DEV panel: the dev palette's tab and panel on top of the app's main window, in a
// development run alone. Its page (assets/js/dev-palette.js) is a view on that window, so
// an app that shows views of its own above its page has it too.
//
// Closed, the view is as small as the tab, so every click beside it is the app's. Each
// require of this file sits in a `@dev-only` block: a production app has no word of it.
// The panel, and a brand's sections in it: docs/desktop/dev-palette.md.

const path = require('path');
const appRoot = require('../utils/app-root.js');
const externalLinks = require('./_external-links.js');
const LoggerLite = require('./logger-lite.js');

const logger = new LoggerLite('dev-palette');

// What the core draws (@omega.js/web's dev-palette-styles.js), in pixels
const TAB = { width: 44, height: 52 };
const PANEL_WIDTH = 320;

const devPalette = {
  _initialized: false,
  _omega:       null,
  _panels:      new Map(), // webContents id of the page -> opens and closes its view

  initialize(omega) {
    if (devPalette._initialized) {
      return;
    }

    devPalette._omega = omega;

    // Every page with the preload can send it, a site in a brand's own web view included, and
    // the panel's page alone is heard
    omega.ipc.handle('desktop:dev-palette:open', ({ open }, event) => {
      const setOpen = devPalette._panels.get(event?.sender.id);

      if (!setOpen) {
        throw new Error('refused: only the DEV panel\'s own page may ask this');
      }

      setOpen(open);
    });

    logger.log('initialize');
    devPalette._initialized = true;
  },

  /**
   * Put the panel on a window. The window manager does it for `main` in a development run.
   * @param {Electron.BrowserWindow} win
   * @returns {Promise<Electron.WebContentsView>} the view, once its page has loaded.
   */
  async attach(win) {
    const { WebContentsView } = require('electron');
    const omega = devPalette._omega;
    const { contentView } = win;

    const view = new WebContentsView({ webPreferences: omega.windows.pagePreferences() });
    const { webContents } = view;
    view.setBackgroundColor('#00000000');

    devPalette._keepOnTop(contentView, view);

    let isOpen = false;
    const place = () => {
      const { width, height } = contentView.getBounds();
      const size = isOpen ? { width: Math.min(PANEL_WIDTH, width), height } : TAB;

      view.setBounds({ ...size, x: width - size.width, y: Math.round((height - size.height) / 2) });
    };

    contentView.on('bounds-changed', place);
    place();

    devPalette._panels.set(webContents.id, (open) => {
      isOpen = open;
      place();
    });

    // It follows the app's session as every window does, and an outside link of a brand's
    // section leaves it as it leaves one
    omega.ipc.addPage(webContents);
    externalLinks.attach(webContents, path.join(appRoot(), 'dist'), omega);

    // Electron leaves the page of a view running when its window goes
    win.once('closed', () => {
      devPalette._panels.delete(webContents.id);
      webContents.close();
    });

    try {
      await webContents.loadFile(omega.windows.viewFile('dev-palette'));
    } catch (e) {
      logger.error('the panel\'s page did not load:', e.message);
    }

    return view;
  },

  // Electron draws the view added last on top, and one added again moves there. So the panel
  // goes on again after each view the app adds. A window answers one `contentView` for life.
  _keepOnTop(contentView, view) {
    const { addChildView } = contentView;

    contentView.addChildView = (added, index) => {
      addChildView.call(contentView, added, index);
      addChildView.call(contentView, view);
    };

    addChildView.call(contentView, view);
  },
};

module.exports = devPalette;
