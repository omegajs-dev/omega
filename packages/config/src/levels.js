/**
 * The ONE cascade: the levels in order, and the lookup that answers which
 * level's file wins. Wherever two levels can hold the same file at one relative
 * path, the strongest level holding it wins, and nothing is ever copied down a
 * level. The config chain and the `.env` folds read the same order.
 * The rule: docs/shared/rulings.md.
 */

const fs = require('node:fs');
const path = require('node:path');

const { resolveCompany } = require('./company.js');

// Weakest first: a later level beats every one before it.
const LEVELS = ['framework', 'company', 'brand', 'target'];

/**
 * Refuse a level path that names no file, is absolute, or climbs out of its level's root.
 * @param {string} relPath
 */
function assertLevelPath(relPath) {
  const normalized = path.normalize(relPath);
  if (normalized === '.') {
    throw new Error(`Level path ${JSON.stringify(relPath)} names no file`);
  }
  if (path.isAbsolute(normalized) || normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
    throw new Error(`Level path ${relPath} must be relative and stay inside its level`);
  }
}

/**
 * The file a root holds at a checked path. A folder of that name is no file, so it
 * never hides a weaker level's.
 * @param {string|null} root
 * @param {string} relPath
 * @returns {string|null} The absolute path, or null.
 */
function heldFile(root, relPath) {
  if (!root) return null;

  const candidate = path.join(root, relPath);
  return fs.statSync(candidate, { throwIfNoEntry: false })?.isFile() ? candidate : null;
}

/**
 * One level's own file, whatever the other levels hold.
 * @param {string|null} root - The level's root, null when the level has none here.
 * @param {string} relPath - Relative to the root, never climbing out of it.
 * @returns {string|null} The absolute path, or null.
 */
function fileAt(root, relPath) {
  assertLevelPath(relPath);
  return heldFile(root, relPath);
}

/**
 * The strongest level holding a relative path. With a list of paths the first
 * level holding ANY of them wins, and inside one level the list order decides.
 * A level the caller hands no root for, or a company not on this machine, is skipped.
 * @param {string|string[]} relPath - One relative path, or a list of them.
 * @param {object} options
 * @param {string} options.brandRoot - The brand (or standalone-project) root; it names the company.
 * @param {string} [options.frameworkRoot] - The framework's own root for this kind of file.
 * @param {object} [options.env] - The env object that names the machine home (default `process.env`).
 * @returns {{ path: string, level: string }|null}
 */
function levelFile(relPath, { brandRoot, frameworkRoot, env = process.env }) {
  const names = [].concat(relPath);
  names.forEach(assertLevelPath);

  // The levels that can hold such a file: a target holds none of its own. Each root is asked
  // only when no stronger level answers, because resolving a company loads its brand.
  const roots = {
    brand: () => brandRoot,
    company: () => (brandRoot ? resolveCompany(brandRoot, undefined, { env }).dir : null),
    framework: () => frameworkRoot,
  };

  for (const level of LEVELS.filter((name) => name in roots).reverse()) {
    const root = roots[level]();
    const found = names.map((name) => heldFile(root, name)).find(Boolean);
    if (found) return { path: found, level };
  }

  return null;
}

module.exports = { LEVELS, levelFile, fileAt };
