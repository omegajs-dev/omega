/**
 * The headless browser every e2e lane drives: the puppeteer of the brand's manager on
 * the one Chrome devkit's chrome.js names, launched with one set of args, closed
 * within a bounded grace. The launch args are the lane contract: `--no-sandbox` +
 * `--disable-dev-shm-usage` start a CI container's Chrome,
 * `--ignore-certificate-errors` loads the mkcert origin.
 */

// Libraries
const { AsyncLocalStorage } = require('node:async_hooks');
const diagnosticsChannel = require('node:diagnostics_channel');
const { once } = require('node:events');
const { resolveChrome, resolvePuppeteer } = require('../chrome.js');
const { clearLockOnExit } = require('../chrome-lock.js');
const { settlesWithin } = require('../settles-within.js');
const { emptyCores } = require('./empty-cores.js');

const LAUNCH_ARGS = [
  '--ignore-certificate-errors',
  '--no-sandbox',
  '--disable-dev-shm-usage',
];

// Puppeteer ends any one command at 180s of its own, and a case is one command; 0 is
// no limit, so a case ends at its own. Every Chrome a test launches takes it.
const PROTOCOL_TIMEOUT = 0;

// How long a Chrome gets to start, puppeteer's own number. Puppeteer holds a launch over a
// pipe to no limit but the one PROTOCOL_TIMEOUT lifts, so `launchBrowser` keeps it itself.
const START_TIMEOUT = 30000;

// How long a closing Chrome gets to exit by itself before it is killed. Puppeteer's
// close waits on the process with no bound, and a loaded machine stretches it to tens of seconds.
const CLOSE_GRACE_MS = 5000;

/**
 * Why no Chrome can launch from `from`, or false when one can: the skip reason
 * a test that needs a real Chrome hands its describe.
 *
 * @param {string} [from] - Directory to look puppeteer up from (default: cwd)
 * @param {object} [options]
 * @param {object} [options.env] - The environment Chrome is found by (default: process.env)
 * @returns {string|false} The message of whichever of resolvePuppeteer and resolveChrome fails, or false
 */
function chromeMissing(from, { env } = {}) {
  try {
    resolveChrome({ puppeteer: resolvePuppeteer(from), env });
    return false;
  } catch (error) {
    return error.message;
  }
}

// The skip of a case about a Chrome's lock folder: Windows makes no link to read it by.
const NO_LOCK_FOLDER = process.platform === 'win32' && 'Chrome makes no lock folder link on Windows';

/**
 * `driver.launch(options)` within `timeout`: past it the Chrome it started is ended, and the
 * error names the executable. The timer goes with the answer, so it never ends a running Chrome.
 * A launch that has not settled names no process, so Node's report of each child started in
 * this launch's own async context finds it, for its lock folder and its end.
 *
 * @param {object} driver - The puppeteer module
 * @param {object} options - puppeteer.launch()'s, with a `timeout` (0 is no limit) and maybe a `signal`
 * @returns {Promise<object>} The puppeteer browser
 */
async function startWithin(driver, { timeout, signal, ...options }) {
  const inLaunch = new AsyncLocalStorage();
  const limit = new AbortController();
  let child = null;
  const onChild = (started) => { if (inLaunch.getStore()) child = started.process; };

  diagnosticsChannel.subscribe('child_process', onChild);
  let timer;
  const late = new Promise((resolve) => { if (timeout > 0) timer = setTimeout(resolve, timeout, null); });
  try {
    const browser = await Promise.race([
      inLaunch.run(true, () => driver.launch({
        ...options,
        timeout: 0,
        signal: signal ? AbortSignal.any([signal, limit.signal]) : limit.signal,
      })),
      late,
    ]);
    if (browser) return browser;
  } finally {
    clearTimeout(timer);
    diagnosticsChannel.unsubscribe('child_process', onChild);
  }

  // Before the end: puppeteer removes the profile that names the folder once Chrome has ended.
  if (child) clearLockOnExit(child);
  const ended = child ? once(child, 'exit') : Promise.resolve();
  limit.abort();
  await settlesWithin(ended, CLOSE_GRACE_MS);
  throw new Error(`Chrome did not start within ${timeout / 1000} seconds: ${options.executablePath}`);
}

/**
 * Launch the lane's browser. Its lock folder in the temp folder goes once its process
 * has ended, however it ended, and a page that crashes is reported at once (empty-cores.js).
 * @param {object} [options] - What is not named here goes to puppeteer.launch() as it is
 * @param {string} [options.from] - Directory to resolve puppeteer from (default: cwd)
 * @param {string[]} [options.args] - Extra Chrome args, appended to LAUNCH_ARGS
 * @param {object} [options.puppeteer] - A puppeteer already loaded (the extension's own)
 * @param {object} [options.env] - The environment Chrome is found by and runs in (default: process.env)
 * @param {string} [options.executablePath] - The Chrome to start (default: the one resolveChrome names)
 * @param {number} [options.timeout] - How long it gets to start (default: START_TIMEOUT; 0 is no limit)
 * @returns {Promise<object>} The puppeteer browser
 */
async function launchBrowser(options = {}) {
  const { from, args = [], puppeteer, env = process.env, executablePath, timeout = START_TIMEOUT, ...launchOptions } = options;
  const driver = puppeteer || resolvePuppeteer(from);
  const chrome = executablePath || resolveChrome({ puppeteer: driver, env });

  emptyCores();
  const browser = await startWithin(driver, {
    headless: true,
    protocolTimeout: PROTOCOL_TIMEOUT,
    ...launchOptions,
    timeout,
    env,
    executablePath: chrome,
    args: [...LAUNCH_ARGS, ...args],
  });
  clearLockOnExit(browser.process());
  return browser;
}

/**
 * Close a Chrome puppeteer launched, killing its process once it has not
 * exited within CLOSE_GRACE_MS.
 *
 * @param {object} browser - The Puppeteer Browser
 * @returns {Promise<void>} Settles once the Chrome process is gone; rejects with the close's own error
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

module.exports = { launchBrowser, closeChrome, chromeMissing, LAUNCH_ARGS, PROTOCOL_TIMEOUT, START_TIMEOUT, NO_LOCK_FOLDER };
