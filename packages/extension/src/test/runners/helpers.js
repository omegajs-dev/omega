/**
 * Shared helpers for the extension's Chrome drivers (chromium.js, boot-app.js):
 * puppeteer, the launch, the target wait, and an evaluate's error. The bounded
 * close is devkit's `closeChrome` (`@omega.js/devkit/test/browser`).
 */

const { PROTOCOL_TIMEOUT } = require('@omega.js/devkit/test/browser');

/**
 * Puppeteer, or null when it is not installed (the layers that need it skip).
 * @returns {object|null} The puppeteer module.
 */
function loadPuppeteer() {
  try {
    return require('puppeteer');
  } catch (e) {
    if (e.code === 'MODULE_NOT_FOUND' && /'puppeteer'/.test(e.message)) return null;
    throw e;
  }
}

/**
 * Launch headless Chrome with one unpacked extension loaded. MV3 workers
 * start only in the new headless mode.
 * @param {object} puppeteer - The puppeteer module.
 * @param {string} extensionDir - The directory holding the extension's manifest.json.
 * @param {string[]} [args] - Chrome switches added after the load's own, e.g. `--host-resolver-rules=...`.
 * @returns {Promise<object>} The Puppeteer Browser.
 */
function launchChrome(puppeteer, extensionDir, args = []) {
  return puppeteer.launch({
    headless: 'new',
    protocolTimeout: PROTOCOL_TIMEOUT,
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      '--no-sandbox',
      '--disable-dev-shm-usage',
      ...args,
    ],
  });
}

/**
 * Resolve a Puppeteer target matching predicate: existing targets first, then
 * `targetcreated` events, resolving null on timeout.
 * @param {object} browser - Puppeteer Browser
 * @param {(target: object) => boolean} predicate
 * @param {number} timeoutMs
 * @returns {Promise<object|null>}
 */
async function waitForTarget(browser, predicate, timeoutMs) {
  const found = browser.targets().find(predicate);
  if (found) return found;
  return new Promise((resolve) => {
    // Cleared once settled: a pending timer keeps the suite's process up to its end.
    const timer = setTimeout(() => done(null), timeoutMs);
    const done = (t) => { clearTimeout(timer); browser.off('targetcreated', handle); resolve(t); };
    const handle = (t) => { if (predicate(t)) done(t); };
    browser.on('targetcreated', handle);
  });
}

/**
 * The error a CDP `Runtime.evaluate` threw or rejected with in a worker or a page, by its own text.
 * @param {object} exceptionDetails - The evaluate's `exceptionDetails`.
 * @returns {Error} An Error carrying the exception's description, else its text.
 */
function evaluationError(exceptionDetails) {
  return new Error((exceptionDetails.exception && exceptionDetails.exception.description) || exceptionDetails.text);
}

module.exports = { loadPuppeteer, launchChrome, waitForTarget, evaluationError };
