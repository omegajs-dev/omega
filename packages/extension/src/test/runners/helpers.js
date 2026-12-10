/**
 * Shared helpers for the extension's Chrome drivers (chromium.js, boot.js):
 * puppeteer, the launch and the bounded close, the target wait, and an evaluate's error.
 */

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
 * @returns {Promise<object>} The Puppeteer Browser.
 */
function launchChrome(puppeteer, extensionDir) {
  return puppeteer.launch({
    headless: 'new',
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      '--no-sandbox',
      '--disable-dev-shm-usage',
    ],
  });
}

// How long a closing Chrome gets to exit by itself before it is killed. Puppeteer's
// close waits on the process with no bound, and a loaded machine stretches it to tens of seconds.
const CLOSE_GRACE_MS = 5000;

/**
 * Close a Chrome launchChrome started, killing its process once it has not
 * exited within CLOSE_GRACE_MS.
 * @param {object} browser - The Puppeteer Browser.
 * @returns {Promise<void>} Settles once the Chrome process is gone.
 */
async function closeChrome(browser) {
  const closing = browser.close();
  let timer;
  const grace = new Promise((resolve) => { timer = setTimeout(() => resolve(true), CLOSE_GRACE_MS); });
  const late = await Promise.race([closing.then(() => false), grace]).finally(() => clearTimeout(timer));
  if (!late) return;
  browser.process().kill('SIGKILL');
  await closing;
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
    const done = (t) => { browser.off('targetcreated', handle); resolve(t); };
    const handle = (t) => { if (predicate(t)) done(t); };
    browser.on('targetcreated', handle);
    setTimeout(() => done(null), timeoutMs);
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

module.exports = { loadPuppeteer, launchChrome, closeChrome, CLOSE_GRACE_MS, waitForTarget, evaluationError };
