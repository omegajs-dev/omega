// Outside-link guard for the windows the window manager makes. A window-open request
// never opens in the app, and a navigation away from the app's own files is stopped;
// either one sends an http(s) address to the system browser and a mailto: one to the
// mail app, and opens nothing else. A raw BrowserWindow or WebContentsView gets none.

const path = require('path');
const { fileURLToPath } = require('url');
const sanitizeURL = require('../utils/sanitize-url.js');
const LoggerLite = require('./logger-lite.js');

const logger = new LoggerLite('external-links');

// The address that goes out: an http(s) one sanitizeURL passes, or a mailto: one for
// the mail app. Anything else answers ''.
function outgoing(url) {
  const safe = sanitizeURL(url);
  if (safe) return safe;
  try {
    return new URL(url).protocol === 'mailto:' ? url : '';
  } catch (e) {
    return ''; // not an address
  }
}

// Read off electron at call time, so a test that swaps shell.openExternal sees the call.
function openOutside(url) {
  const address = outgoing(url);
  if (!address) {
    logger.warn('refused an address that is neither http(s) nor mailto:');
    return;
  }
  // The origin alone: a path or a query can carry a token.
  const { protocol, origin } = new URL(address);
  logger.log(`opening outside the app: ${protocol === 'mailto:' ? protocol : origin}`);
  require('electron').shell.openExternal(address);
}

// True for a file: address inside `ownRoot`, the folder the window loads its views from.
function isOwnFile(url, ownRoot) {
  let file;
  try {
    file = fileURLToPath(url);
  } catch (e) {
    return false; // not a file: address
  }
  const relative = path.relative(ownRoot, file);
  return relative !== '' && relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative);
}

/**
 * Guard one window's webContents: deny every window-open request and stop every
 * navigation outside `ownRoot`, opening an http(s) address in the system browser
 * and a mailto: one in the mail app.
 *
 * @param {Electron.WebContents} webContents - The named window's contents
 * @param {string} ownRoot - The folder holding the app's own files (`<appRoot>/dist`)
 */
function attach(webContents, ownRoot) {
  webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });

  // Fires for a link click or a page's own location change; a loadFile from main does not.
  webContents.on('will-navigate', (event) => {
    if (isOwnFile(event.url, ownRoot)) return;
    event.preventDefault();
    openOutside(event.url);
  });
}

module.exports = { attach };
