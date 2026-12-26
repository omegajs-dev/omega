// Outside-link guard for the windows the window manager makes. A window-open request
// never opens in the app, and a navigation away from the app's own files is stopped,
// unless it stays on the brand's website; either one sends an http(s) address to the
// system browser and a mailto: one to the mail app, and opens nothing else. A raw
// BrowserWindow or WebContentsView gets none.

const path = require('path');
const { fileURLToPath } = require('url');
const { isInside } = require('@omega.js/devkit/typed-path');
const sanitizeURL = require('../utils/sanitize-url.js');
const { websiteRoute } = require('../utils/url-helpers.js');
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

/**
 * Whether an address is one of the app's own files.
 * @param {string} url
 * @param {string} ownRoot - the folder a window loads its views from, `<appRoot>/dist`
 * @returns {boolean} true for a file: address inside it
 */
function isOwnFile(url, ownRoot) {
  let file;
  try {
    file = fileURLToPath(url);
  } catch (e) {
    return false; // not a file: address
  }
  return path.relative(ownRoot, file) !== '' && isInside(ownRoot, file);
}

/**
 * Guard one window's webContents: deny every window-open request and stop every
 * navigation outside `ownRoot`, opening an http(s) address in the system browser
 * and a mailto: one in the mail app. A window that shows the brand's website may
 * move on within it, as it does when it comes back from the website's `/signin`.
 * A redirect of the website's server is judged as a link on it is.
 *
 * @param {Electron.WebContents} webContents - The named window's contents
 * @param {string} ownRoot - The folder holding the app's own files (`<appRoot>/dist`)
 * @param {object} omega - The main-process instance, which knows the website's address
 */
function attach(webContents, ownRoot, omega) {
  const isOnSite = (url) => websiteRoute(omega, url) !== null;
  // The address the page of the window was sent to last, by a link or by main
  let asked = '';

  webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });

  // Fires for a link click or a page's own location change; a loadFile from main does not.
  webContents.on('will-navigate', (event) => {
    if (isOwnFile(event.url, ownRoot)) return;
    if (isOnSite(webContents.getURL()) && isOnSite(event.url)) return;
    event.preventDefault();
    openOutside(event.url);
  });

  webContents.on('did-start-navigation', ({ url, isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) asked = url;
  });

  // A server's redirect fires no `will-navigate`. The website's may stay on the website, as
  // its links may. A redirect of any other site is main's own order, and a frame's is its page's.
  webContents.on('will-redirect', (event) => {
    if (!event.isMainFrame || !isOnSite(asked) || isOnSite(event.url)) return;
    event.preventDefault();
    openOutside(event.url);
  });
}

module.exports = { attach, isOwnFile };
