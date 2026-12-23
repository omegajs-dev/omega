/**
 * Shared helpers for the extension's Chrome drivers (chromium.js, boot-app.js):
 * puppeteer, the launch, the target wait, and an evaluate's error.
 * The launch is devkit's `launchBrowser` and the bounded close its `closeChrome` (`@omega.js/devkit/test/browser`).
 */

const { launchBrowser, closeChrome } = require('@omega.js/devkit/test/browser');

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
 * Launch headless Chrome with one unpacked extension loaded, through devkit's
 * launch. MV3 workers start only in the new headless mode, puppeteer's `true`.
 * @param {object} puppeteer - The puppeteer module.
 * @param {string} extensionDir - The directory holding the extension's manifest.json.
 * @param {string[]} [args] - Chrome switches the launch adds, e.g. `--host-resolver-rules=...`.
 * @param {{env?: object}} [options] - The environment Chrome is found by and runs in (default: process.env).
 * @returns {Promise<object>} The Puppeteer Browser, the extension loaded; rejects with Chrome's reason when it will not load.
 */
async function launchChrome(puppeteer, extensionDir, args = [], { env } = {}) {
  // Google's own Chrome ignores `--load-extension`; the debugger's load works in every
  // Chrome, over a pipe alone. The load is asked for here: puppeteer never awaits the
  // folders its `enableExtensions` list names, so a refused one would fail no launch.
  const browser = await launchBrowser({ puppeteer, env, args, pipe: true, enableExtensions: true });
  try {
    await browser.installExtension(extensionDir);
    return browser;
  } catch (error) {
    await closeChrome(browser);
    throw new Error(`Chrome did not load the extension at ${extensionDir}: ${error.message}`);
  }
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
