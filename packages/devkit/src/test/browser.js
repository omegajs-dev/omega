/**
 * The headless browser every e2e lane drives: resolved from the BRAND ROOT,
 * launched with one set of args, closed within a bounded grace.
 *
 * `@omega.js/manager` carries puppeteer, so resolution walks up to the manifest
 * DECLARING the manager (a target's lane and the brand's resolve the same
 * Chrome); with none above it, the NEAREST manifest answers. The launch args
 * are the lane contract: `--no-sandbox` + `--disable-dev-shm-usage` start a CI
 * container's Chrome, `--ignore-certificate-errors` loads the mkcert origin.
 */

// Libraries
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');
const { clearLockOnExit } = require('../chrome-lock.js');
const { emptyCores } = require('./empty-cores.js');

// The dependency that identifies a BRAND root — every brand installs it.
const BRAND_DEPENDENCY = '@omega.js/manager';

const LAUNCH_ARGS = [
  '--ignore-certificate-errors',
  '--no-sandbox',
  '--disable-dev-shm-usage',
];

// Puppeteer ends any one command at 180s of its own, and a case is one command; 0 is
// no limit, so a case ends at its own. Every Chrome a test launches takes it.
const PROTOCOL_TIMEOUT = 0;

/**
 * The directory puppeteer resolves from: the nearest package.json declaring
 * @omega.js/manager, else the NEAREST package.json above `fromDir`.
 *
 * The fallback is the nearest and never the outermost, because resolution only
 * needs a starting point node can climb from: from the nearest manifest it
 * reaches every install above it, while jumping to the outermost would skip
 * the nearer copy a nested install deliberately put there.
 *
 * @param {string} [fromDir] - Directory to walk up from (default: cwd)
 * @returns {string|null} The resolved root, or null when no manifest exists
 */
function puppeteerRoot(fromDir) {
  let dir = path.resolve(fromDir || process.cwd());
  let nearest = null;

  while (true) {
    const manifestPath = path.join(dir, 'package.json');
    if (fs.existsSync(manifestPath)) {
      if (nearest === null) nearest = dir;
      let manifest = null;
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      } catch (e) {
        manifest = null; // an unreadable manifest is not a brand root, keep walking
      }
      const declares = manifest && ['dependencies', 'devDependencies', 'peerDependencies']
        .some((field) => manifest[field] && manifest[field][BRAND_DEPENDENCY]);
      if (declares) {
        return dir;
      }
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      return nearest;
    }
    dir = parent;
  }
}

/**
 * The brand root's puppeteer, with its Chrome proved present.
 *
 * THROWS rather than degrading: a lane that cannot launch a browser has to
 * decide for itself whether that is a skip (the monorepo's own lanes print one
 * line and exit 0) or a failure — this module never decides it for them.
 *
 * @param {string} [fromDir] - Directory to walk up from (default: cwd)
 * @returns {object} The puppeteer module
 */
function resolvePuppeteer(fromDir) {
  const root = puppeteerRoot(fromDir);
  if (!root) {
    throw new Error(`no package.json above ${path.resolve(fromDir || process.cwd())} — puppeteer cannot be resolved`);
  }

  let puppeteer;
  try {
    puppeteer = createRequire(path.join(root, 'package.json'))('puppeteer');
  } catch (error) {
    throw new Error(`puppeteer is not installed at ${root} (${BRAND_DEPENDENCY} carries it — run npm install)`);
  }

  const chrome = puppeteer.executablePath();
  if (!chrome || !fs.existsSync(chrome)) {
    throw new Error(`puppeteer's Chrome is not installed at ${chrome} — run \`npx puppeteer browsers install chrome\``);
  }

  return puppeteer;
}

/**
 * Why no Chrome can launch from `fromDir`, or false when one can: the skip
 * reason a test that needs a real Chrome hands its describe.
 *
 * @param {string} [fromDir] - Directory to walk up from (default: cwd)
 * @returns {string|false} resolvePuppeteer's error message, or false
 */
function chromeMissing(fromDir) {
  try {
    resolvePuppeteer(fromDir);
    return false;
  } catch (error) {
    return error.message;
  }
}

// The skip of a case about a Chrome's lock folder: Windows makes no link to read it by.
const NO_LOCK_FOLDER = process.platform === 'win32' && 'Chrome makes no lock folder link on Windows';

/**
 * Launch the lane's browser. Its lock folder in the temp folder goes once its process
 * has ended, however it ended, and a page that crashes is reported at once (empty-cores.js).
 *
 * @param {object} [options]
 * @param {string} [options.from] - Directory to resolve puppeteer from (default: cwd)
 * @param {string[]} [options.args] - Extra Chrome args, appended to LAUNCH_ARGS
 * @param {object} [options.puppeteer] - A puppeteer already loaded (the extension's own)
 * @param {...*} [options.rest] - Forwarded to puppeteer.launch()
 * @returns {Promise<object>} The puppeteer browser
 */
async function launchBrowser(options = {}) {
  const { from, args = [], puppeteer, ...launchOptions } = options;
  const driver = puppeteer || resolvePuppeteer(from);

  emptyCores();
  const browser = await driver.launch({
    headless: true,
    protocolTimeout: PROTOCOL_TIMEOUT,
    ...launchOptions,
    args: [...LAUNCH_ARGS, ...args],
  });
  clearLockOnExit(browser.process());
  return browser;
}

// How long a closing Chrome gets to exit by itself before it is killed. Puppeteer's
// close waits on the process with no bound, and a loaded machine stretches it to tens of seconds.
const CLOSE_GRACE_MS = 5000;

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

module.exports = { launchBrowser, closeChrome, resolvePuppeteer, chromeMissing, puppeteerRoot, LAUNCH_ARGS, PROTOCOL_TIMEOUT, BRAND_DEPENDENCY, NO_LOCK_FOLDER };
