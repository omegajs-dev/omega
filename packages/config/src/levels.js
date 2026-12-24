/**
 * The ONE cascade: the levels in order, the lookups that answer which level's file
 * or folder wins, the reading of a path typed in a `.env`, and the tree that also
 * says where a new file goes. Wherever two levels can hold the same thing at one
 * relative path, the strongest level holding it wins, and nothing is ever copied
 * down a level. The config chain and the `.env` folds read the same order.
 * The rule: docs/shared/rulings.md.
 */

const fs = require('node:fs');
const path = require('node:path');

const { resolveCompanyRoot } = require('./company.js');

// Weakest first: a later level beats every one before it.
const LEVELS = ['framework', 'company', 'brand', 'target'];

const badLevelPath = (message) => Object.assign(new Error(message), { code: 'LEVEL_PATH' });

/**
 * Refuse a level path that names no file, is absolute, or climbs out of its level's root.
 * @param {string} relPath
 * @throws {Error} coded 'LEVEL_PATH', for a caller whose path is typed by a person
 */
function assertLevelPath(relPath) {
  const normalized = path.normalize(relPath);
  if (normalized === '.') {
    throw badLevelPath(`Level path ${JSON.stringify(relPath)} names no file`);
  }
  if (path.isAbsolute(normalized) || normalized === '..' || normalized.startsWith(`..${path.sep}`)) {
    throw badLevelPath(`Level path ${relPath} must be relative and stay inside its level`);
  }
}

/**
 * What sits at a path, or nothing. A name too long for any file is nothing too: that is a
 * key's own text pasted where its path goes, and it must not end the command that asked.
 * @param {string} candidate
 * @returns {fs.Stats|undefined}
 */
function statAt(candidate) {
  try {
    return fs.statSync(candidate, { throwIfNoEntry: false });
  } catch (error) {
    if (error.code !== 'ENAMETOOLONG') throw error;
    return undefined;
  }
}

// A folder named like a file is no file, and the reverse, so neither ever hides a
// weaker level's.
const isFile = (candidate) => Boolean(statAt(candidate)?.isFile());
const isFolder = (candidate) => Boolean(statAt(candidate)?.isDirectory());

/**
 * One level's own file, whatever the other levels hold.
 * @param {string|null} root - The level's root, null when the level has none here.
 * @param {string} relPath - Relative to the root, never climbing out of it.
 * @returns {string|null} The absolute path, or null.
 */
function fileAt(root, relPath) {
  assertLevelPath(relPath);
  const candidate = root ? path.join(root, relPath) : null;
  return candidate && isFile(candidate) ? candidate : null;
}

/**
 * The one walk over the levels, strongest first, every lookup below is.
 * @param {string|string[]} relPath
 * @param {object} options - levelFile's options
 * @param {function(string): boolean} isHeld - Whether a candidate path holds the thing looked for.
 * @returns {{ path: string, level: string }|null}
 */
function strongestLevel(relPath, { targetRoot, brandRoot, companyRoot, frameworkRoot, env = process.env }, isHeld) {
  const names = [].concat(relPath);
  names.forEach(assertLevelPath);

  // Each root is asked only when no stronger level answers, because resolving a company
  // loads its brand.
  const roots = {
    target: () => targetRoot,
    brand: () => brandRoot,
    company: () => (companyRoot === undefined ? resolveCompanyRoot(brandRoot, { env }) : companyRoot),
    framework: () => frameworkRoot,
  };

  for (const level of [...LEVELS].reverse()) {
    const root = roots[level]();
    const found = root && names.map((name) => path.join(root, name)).find(isHeld);
    if (found) return { path: found, level };
  }

  return null;
}

/**
 * The strongest level holding a file. With a list of paths the first level holding
 * ANY of them wins, and inside one level the list order decides. A level with no root is skipped.
 * @param {string|string[]} relPath - One relative path, or a list of them.
 * @param {object} options - Each root is the folder that level keeps this kind of file under.
 * @param {string} [options.targetRoot]
 * @param {string} [options.brandRoot] - The brand (or standalone-project) root.
 * @param {string|null} [options.companyRoot] - Null: no company. Left out: resolved from `brandRoot`.
 * @param {string} [options.frameworkRoot]
 * @param {object} [options.env] - The env object that names the machine home (default `process.env`).
 * @returns {{ path: string, level: string }|null}
 */
function levelFile(relPath, options) {
  return strongestLevel(relPath, options, isFile);
}

/**
 * The strongest level holding a folder: won WHOLE, so no weaker level's folder of
 * that name fills what it lacks.
 * @param {string|string[]} relPath - One relative path, or a list of them.
 * @param {object} options - levelFile's, plus `isDir`.
 * @param {function(string): boolean} [options.isDir] - The check asked of each level's folder, for a caller that records its reads.
 * @returns {{ path: string, level: string }|null}
 */
function levelDir(relPath, { isDir = isFolder, ...options }) {
  return strongestLevel(relPath, options, isDir);
}

/**
 * The file a path typed in a `.env` names: a full path is read as it is, a relative one is
 * levelFile's answer, with every place asked on the way.
 * @param {string} typed - The path as typed.
 * @param {object} options - levelFile's `targetRoot`, `brandRoot`, `companyRoot` and `env`.
 * @returns {{ path: string|null, places: string[] }} `path` the file's full path, null when no
 *   level holds it; `places` the full paths asked, strongest level first.
 * @throws {Error} levelFile's own, for a relative path that climbs out of its level.
 */
function typedFile(typed, options) {
  const places = [];
  const asked = (place) => {
    places.push(place);
    return isFile(place);
  };

  if (path.isAbsolute(typed)) return { path: asked(typed) ? typed : null, places };

  const found = strongestLevel(typed, options, asked);
  return { path: found && found.path, places };
}

/**
 * A value typed where a path goes, as a message may print it: a secret pasted there by
 * mistake is counted, never shown. For a message only: the lookup reads any name.
 * @param {string} value - The value as typed.
 * @returns {string} The value itself when it reads like the name of a file: one line, at most
 *   1024 characters, ending in a dot and 1 to 5 letters or digits. Else what to say of it.
 */
function shownValue(value) {
  if (value.length <= 1024 && /^.*\.[a-z0-9]{1,5}$/i.test(value)) return value;

  return `a value of ${value.length} characters, not shown because it looks like no file name`;
}

/**
 * One folder a brand and its company both hold, each file in it looked up on its own.
 * @param {string} folder - Relative to the brand root and the company tree alike.
 * @param {object} input - levelFile's `brandRoot`, `companyRoot` and `env`.
 * @returns {{ dirs: string[], find: Function, path: Function }} `dirs` the folder at each level, brand
 *   first, for a message only; `find(rel)` levelFile's `{ path, level }` or null; `path(rel)` where that
 *   file is written: the place it is held, else the company's folder, so its brands share it, else the brand's.
 */
function levelTree(folder, { brandRoot, env, companyRoot = resolveCompanyRoot(brandRoot, { env }) }) {
  const dirs = [brandRoot, companyRoot].filter(Boolean).map((root) => path.join(root, folder));
  const find = (rel) => levelFile(path.join(folder, rel), { brandRoot, companyRoot });

  return { dirs, find, path: (rel) => find(rel)?.path || path.join(dirs.at(-1), rel) };
}

module.exports = { LEVELS, levelFile, levelDir, levelTree, typedFile, shownValue, fileAt };
