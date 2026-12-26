/**
 * Which Chrome an omega program starts: `resolveChrome()` is the one answer, for
 * the test lanes, `omega audit`, the mcp-router launcher and a brand's own scripts.
 * It never searches for a system Chrome: a person who wants theirs names it in
 * CHROME_PATH. Nothing here needs an npm package, so any package can vendor it.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { resolvePackageRealDir } = require('./installed-package.js');

// The dependency that identifies a BRAND root: every brand installs it, and it carries puppeteer.
const BRAND_DEPENDENCY = '@omega.js/manager';

/**
 * Does this folder's package.json declare @omega.js/manager? One that cannot be read does not.
 *
 * @param {string} dir - The folder
 * @returns {boolean}
 */
function declaresManager(dir) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch (e) {
    return false;
  }
  return ['dependencies', 'devDependencies', 'peerDependencies'].some((field) => Boolean(manifest?.[field]?.[BRAND_DEPENDENCY]));
}

/**
 * The directory the look-up of puppeteer starts at: the nearest package.json declaring
 * @omega.js/manager, else the NEAREST package.json above `from`. Never the
 * outermost: node climbs from the nearest to every install above it, and the
 * outermost would skip a nearer copy a nested install put there.
 *
 * @param {string} [from] - Directory to walk up from (default: cwd)
 * @returns {string|null} The resolved root, or null when no manifest exists
 */
function puppeteerRoot(from) {
  let dir = path.resolve(from || process.cwd());
  let nearest = null;

  while (true) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      if (nearest === null) nearest = dir;
      if (declaresManager(dir)) return dir;
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      return nearest;
    }
    dir = parent;
  }
}

/**
 * The puppeteer the manager loads, or the nearest package's own where no brand is above `from`:
 * the driver alone, since whether a Chrome is there is `resolveChrome`'s answer.
 *
 * @param {string} [from] - Directory to walk up from (default: cwd)
 * @returns {object} The puppeteer module
 * @throws {Error} When no package.json is above `from`, or the manager or puppeteer is not installed
 */
function resolvePuppeteer(from) {
  const root = puppeteerRoot(from);
  if (!root) {
    throw new Error(`no package.json above ${path.resolve(from || process.cwd())}: puppeteer cannot be resolved`);
  }

  // The manager's REAL folder: npm puts what a linked package needs beside that, never in the brand
  const home = declaresManager(root) ? resolvePackageRealDir(BRAND_DEPENDENCY, root) : root;
  if (!home) {
    throw new Error(`${BRAND_DEPENDENCY} is not installed at ${root}, and puppeteer comes with it: run npm install there`);
  }

  try {
    return createRequire(path.join(home, 'package.json'))('puppeteer');
  } catch (error) {
    // A puppeteer that is there and fails to load says its own reason
    if (error.code !== 'MODULE_NOT_FOUND') throw error;

    // npm install mends nothing inside a node_modules: the folder that holds it is the one to name
    const [installFolder] = home.split(`${path.sep}node_modules${path.sep}`);
    throw new Error(`puppeteer is not installed at ${installFolder} (${BRAND_DEPENDENCY} carries it: run npm install there)`);
  }
}

/** Is there a file at this path, a link followed? */
function isFile(file) {
  const stats = fs.statSync(file, { throwIfNoEntry: false });
  return stats !== undefined && stats.isFile();
}

/**
 * The Chrome a puppeteer is made for.
 *
 * @param {object} [puppeteer] - A puppeteer already loaded (default: the one found from `from`)
 * @param {string} [from] - Directory puppeteer is looked up from
 * @returns {string|null} Its path, or null with no puppeteer or no Chrome of its own on disk
 */
function puppeteerChrome(puppeteer, from) {
  try {
    const executable = (puppeteer || resolvePuppeteer(from)).executablePath();
    return isFile(executable) ? executable : null;
  } catch (e) {
    return null; // no puppeteer here, or one with no Chrome to name: the download folder is next
  }
}

/**
 * The folder puppeteer downloads its Chromes to, one folder per version.
 *
 * @param {object} env - The environment naming PUPPETEER_CACHE_DIR
 * @returns {string} Absolute path
 */
function downloadFolder(env) {
  return path.resolve(env.PUPPETEER_CACHE_DIR || path.join(os.homedir(), '.cache', 'puppeteer'), 'chrome');
}

/** A folder's entry names, or none where there is no such folder. */
function entriesOf(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (e) {
    return [];
  }
}

/**
 * The executable one version folder holds. macOS hides it inside an .app bundle
 * whose name changes with the channel, so that leg looks; the others are fixed paths.
 *
 * @param {string} versionDir - Absolute `<download folder>/<version>` directory
 * @param {string} platform - A process.platform value
 * @param {string} arch - A process.arch value
 * @returns {string|null} Absolute executable path, or null when this folder has none
 */
function executableIn(versionDir, platform, arch) {
  if (platform === 'darwin') {
    const root = path.join(versionDir, arch === 'arm64' ? 'chrome-mac-arm64' : 'chrome-mac-x64');
    for (const bundle of entriesOf(root).filter((entry) => entry.endsWith('.app'))) {
      const macos = path.join(root, bundle, 'Contents', 'MacOS');
      const [binary] = entriesOf(macos);
      if (binary) return path.join(macos, binary);
    }
    return null;
  }

  const relative = platform === 'win32'
    ? path.join('chrome-win64', 'chrome.exe')
    : path.join('chrome-linux64', 'chrome');
  const executable = path.join(versionDir, relative);
  return isFile(executable) ? executable : null;
}

/**
 * Compare two version folder names (`mac_arm-150.0.7871.24`) by version, newest
 * first: a plain string sort puts 99 above 150.
 *
 * @param {string} a - A folder name
 * @param {string} b - Another folder name
 * @returns {number} Sort order
 */
function byVersionDesc(a, b) {
  const parts = (name) => (name.split('-').pop() || '').split('.').map((piece) => Number.parseInt(piece, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (right[index] || 0) - (left[index] || 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

/**
 * The newest Chrome for Testing in a download folder.
 *
 * @param {object} options
 * @param {string} options.cacheDir - The folder holding one folder per version
 * @param {string} [options.platform] - A process.platform value (default: this machine's)
 * @param {string} [options.arch] - A process.arch value (default: this machine's)
 * @returns {string|null} Absolute executable path, or null when the folder holds none
 */
function newestChromeForTesting({ cacheDir, platform = process.platform, arch = process.arch }) {
  for (const version of entriesOf(cacheDir).sort(byVersionDesc)) {
    const executable = executableIn(path.join(cacheDir, version), platform, arch);
    if (executable) return executable;
  }
  return null;
}

/**
 * The Chrome to start: `CHROME_PATH`, else the installed puppeteer's own, else the
 * newest Chrome for Testing in puppeteer's download folder.
 *
 * @param {object} [options]
 * @param {string} [options.from] - Directory puppeteer is looked up from (default: cwd)
 * @param {object} [options.puppeteer] - A puppeteer already loaded, asked in place of the one found from `from`
 * @param {object} [options.env] - The environment naming CHROME_PATH and PUPPETEER_CACHE_DIR (default: process.env)
 * @returns {string} Absolute executable path
 * @throws {Error} When CHROME_PATH names no file, or there is no Chrome
 */
function resolveChrome({ from, puppeteer, env = process.env } = {}) {
  if (env.CHROME_PATH) {
    if (!isFile(env.CHROME_PATH)) {
      throw new Error(`CHROME_PATH names no file: ${env.CHROME_PATH}`);
    }
    return path.resolve(env.CHROME_PATH);
  }

  const chrome = puppeteerChrome(puppeteer, from) || newestChromeForTesting({ cacheDir: downloadFolder(env) });
  if (!chrome) {
    throw new Error('no Chrome is installed: run `npx puppeteer browsers install chrome`, or point CHROME_PATH at one');
  }
  return chrome;
}

module.exports = { resolveChrome, newestChromeForTesting, puppeteerRoot, resolvePuppeteer, BRAND_DEPENDENCY };
