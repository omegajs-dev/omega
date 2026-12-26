/**
 * Where a package stands as a folder has it installed: the ONE answer, Node's own
 * modules only, so chrome.js can ask it wherever it is vendored.
 */

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

/**
 * The ONE node_modules walk: the first `node_modules/<name>` holding a
 * package.json, climbing from fromDir (Node's own order, so a hoisted copy is
 * found from a nested target). The entry as installed: a link stays a link,
 * for the callers that ask whether the install IS one.
 * @param {string} packageName - Package name (e.g. '@omega.js/web').
 * @param {string} fromDir - Directory to resolve from.
 * @returns {string|null} The installed package directory, or null when nothing is installed.
 */
function resolvePackageDir(packageName, fromDir) {
  for (let dir = path.resolve(fromDir); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', packageName);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
    if (path.dirname(dir) === dir) {
      return null;
    }
  }
}

/**
 * Resolve a package's REAL on-disk directory as seen from fromDir, mirroring
 * Node resolution. require.resolve of '<name>/package.json' first (works when
 * the exports map exposes './package.json', as the backend's does), then the
 * resolvePackageDir walk (most framework maps expose no './package.json',
 * and a missing dist makes the '.' entry unresolvable: the stale case this exists for).
 * @param {string} packageName - Package name (e.g. '@omega.js/web').
 * @param {string} fromDir - Directory to resolve from.
 * @returns {string|null} Real package directory, or null when unresolvable.
 */
function resolvePackageRealDir(packageName, fromDir) {
  try {
    const req = createRequire(path.join(fromDir, 'package.json'));
    return fs.realpathSync(path.dirname(req.resolve(`${packageName}/package.json`)));
  } catch (e) {
    // Fall through to the manual walk
  }

  const installed = resolvePackageDir(packageName, fromDir);
  return installed && fs.realpathSync(installed);
}

module.exports = { resolvePackageDir, resolvePackageRealDir };
