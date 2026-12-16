/**
 * Shared helpers for the extension's Chrome drivers (chromium.js, boot-app.js):
 * puppeteer, the launch and its run switches, the target wait, and an evaluate's error.
 * The launch is devkit's `launchBrowser` and the bounded close its `closeChrome` (`@omega.js/devkit/test/browser`).
 */

const { launchBrowser } = require('@omega.js/devkit/test/browser');

// A normal run's Chrome resolves no host but this machine, whatever the extension points at.
const OFFLINE_ARGS = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'];

/**
 * The Chrome switches every launch of one run adds: OFFLINE_ARGS, none in extended mode.
 * @param {object} env - The run's environment, naming TEST_EXTENDED_MODE.
 * @returns {string[]} The switches.
 */
function chromeArgs(env) {
  return env.TEST_EXTENDED_MODE ? [] : OFFLINE_ARGS;
}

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
 * @param {string[]} [args] - Chrome switches added after the load's own, e.g. `--host-resolver-rules=...`.
 * @returns {Promise<object>} The Puppeteer Browser.
 */
function launchChrome(puppeteer, extensionDir, args = []) {
  return launchBrowser({
    puppeteer,
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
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

module.exports = { OFFLINE_ARGS, chromeArgs, loadPuppeteer, launchChrome, waitForTarget, evaluationError };
