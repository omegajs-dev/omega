// Whose page asks main, or hears it: the app's own files and the brand's website are its own,
// and a page of any other site is foreign. Every page in a window or a view with the preload
// reaches main's messages, a site in a brand's own web view included, so what hands over the
// session or what the app keeps judges the page first. Main itself asks with no event.

const path = require('path');
const { isOwnFile } = require('./_external-links.js');
const appRoot = require('../utils/app-root.js');
const { websiteRoute } = require('../utils/url-helpers.js');

/**
 * Whether a page at this address is the app's own or the website's.
 * @param {object} omega - the main-process instance, which knows the website's address
 * @param {string} url
 * @returns {boolean}
 */
function isOwnPage(omega, url) {
  return isOwnFile(url, path.join(appRoot(), 'dist')) || websiteRoute(omega, url) !== null;
}

/**
 * Whether a page of another site is asking.
 * @param {object} omega - the main-process instance
 * @param {Electron.IpcMainInvokeEvent|null} event - the message's, null when main asks itself
 * @returns {boolean}
 */
function isForeign(omega, event) {
  return Boolean(event) && !isOwnPage(omega, event.senderFrame?.url);
}

/**
 * Refuse a page of another site: the ipc bus writes the refusal to the log and hands it on.
 * @param {object} omega - the main-process instance
 * @param {Electron.IpcMainInvokeEvent|null} event - the message's, null when main asks itself
 * @param {string} what - what the page may not do, "sign in or out"
 */
function refuseForeign(omega, event, what) {
  if (isForeign(omega, event)) {
    throw new Error(`refused: only a page of the app or of its website may ${what}`);
  }
}

/**
 * Tell every page but those of other sites.
 * @param {object} omega - the main-process instance
 * @param {string} channel
 * @param {*} payload
 */
function tellOwnPages(omega, channel, payload) {
  omega.ipc.broadcast(channel, payload, ({ webContents }) => isOwnPage(omega, webContents.mainFrame.url));
}

module.exports = { isForeign, refuseForeign, tellOwnPages };
