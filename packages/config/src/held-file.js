/**
 * The ONE lookup of a kept file: a row of the env schema says where its file is at each level
 * that may hold it (`heldAt`), and levelFile picks the strongest. A row that names this computer
 * in place of the levels (`machine`) has its file in OMEGA's own folder here. A path typed in a
 * `.env` is typedFile's to read, and it is asked first.
 * The fields of a row: docs/shared/config.md § The env schema.
 */

const path = require('node:path');

const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const { omegaHome } = require('@omega.js/devkit/omega-home');
const { resolveCompanyRoot } = require('./company.js');
const { ENV_SCHEMA, envSchemaEntry } = require('./env-schema.js');
const { LEVELS, levelFile, fileAt } = require('./levels.js');

// A blank in a kept path, such as `{type}`
const BLANK = /\{(\w+)\}/g;

// Where a file no level holds goes: the company's folder, so its brands share it, else the brand's
const HOME_LEVELS = ['company', 'brand', 'target'];

// The place of a file that sits in no brand's folder: OMEGA's own folder on this computer
const MACHINE = 'machine';

/**
 * A row's kept paths, by level.
 * @param {string} name - The row.
 * @returns {Object<string, string>} Level, or `machine`, to path, its blanks as written.
 * @throws {Error} For a row that names no path.
 */
function keptPaths(name) {
  const heldAt = envSchemaEntry(name)?.heldAt || {};
  const kept = Object.entries(heldAt).filter(([level]) => level === MACHINE || LEVELS.includes(level));
  if (kept.length === 0) throw new Error(`${name}: the env schema names no path its file is kept at`);

  return Object.fromEntries(kept);
}

/**
 * Put the values in a kept path's blanks.
 * @param {string} name - The row, for the error.
 * @param {string} kept - The path as the row writes it.
 * @param {Object<string, string>} parts - Blank to value.
 * @returns {string}
 * @throws {Error} For a blank with no value.
 */
function fillBlanks(name, kept, parts) {
  return kept.replace(BLANK, (blank, part) => {
    const value = String(parts[part] ?? '').trim();
    if (!value) throw new Error(`${name}: no value for ${blank}`);

    return value;
  });
}

/** heldFile's answer for a file in OMEGA's own folder on this computer, which no level holds. */
function machineFile(relPath, { env }) {
  const root = omegaHome({ env });
  const found = fileAt(root, relPath);
  const home = path.join(root, relPath);

  return { path: found, level: found && MACHINE, home, places: [home] };
}

/**
 * The file a row names: where it is, and where a new one goes.
 * @param {string} name - The row.
 * @param {object} [options] - levelFile's roots and `env`: a null `companyRoot` is no company,
 *   and one left out is resolved from `brandRoot`, for a row that names the company alone. A row
 *   kept on this computer reads `env` alone.
 * @param {Object<string, string>} [options.parts] - The value of each blank.
 * @returns {{ path: string|null, level: string|null, home: string|null, places: string[] }}
 *   `home` where it is written: the place it is held, else the company's, else the brand's.
 *   `places` every full path the row names here, the strongest level first, for a message.
 */
function heldFile(name, { targetRoot, brandRoot, companyRoot, env, parts = {} } = {}) {
  const paths = Object.fromEntries(Object.entries(keptPaths(name)).map(([level, kept]) => [level, fillBlanks(name, kept, parts)]));
  if (paths[MACHINE]) return machineFile(paths[MACHINE], { env });

  const company = paths.company && companyRoot === undefined ? resolveCompanyRoot(brandRoot, { env }) : companyRoot;

  const roots = { target: targetRoot, brand: brandRoot, company };
  const placeAt = (level) => (paths[level] && roots[level] ? path.join(roots[level], paths[level]) : null);
  const found = levelFile(paths, { targetRoot, brandRoot, companyRoot: company, env });

  return {
    path: found ? found.path : null,
    level: found ? found.level : null,
    home: found ? found.path : HOME_LEVELS.map(placeAt).find(Boolean) || null,
    places: [...LEVELS].reverse().map(placeAt).filter(Boolean),
  };
}

/**
 * The folder a row's file sits in, at the brand and the company alike, up to its first blank.
 * @param {string} name - The row.
 * @returns {string} Relative to the level's root, or to OMEGA's own folder on this computer, such as `.omega/auth`.
 */
function heldFolder(name) {
  const { brand, company, machine } = keptPaths(name);
  const [fixed] = (brand || company || machine).split('{');

  return fixed.slice(0, fixed.lastIndexOf('/'));
}

/**
 * The blanks of a row read back from a file's name, for a download that names its own.
 * @param {string} name - The row.
 * @param {string} file - The file's name, such as `AuthKey_ABC123DEFG.p8`.
 * @returns {Object<string, string>|null} Blank to value, null for a name of another shape. A
 *   value is letters, digits, `-` and `_`.
 */
function heldParts(name, file) {
  const [kept] = Object.values(keptPaths(name));
  // The odd pieces of the split are the blanks' own names
  const shape = path.posix.basename(kept).split(BLANK)
    .map((piece, index) => (index % 2 ? `(?<${piece}>[A-Za-z0-9_-]+)` : escapeRegex(piece)))
    .join('');
  const match = new RegExp(`^${shape}$`).exec(file);

  return match && { ...match.groups };
}

/**
 * The keys whose `.env` line holds the path of a file, of those that go to a target.
 * @param {string} target - Target name ('desktop', ...).
 * @returns {string[]} Env var names, in schema order.
 */
function typedFileKeys(target) {
  return ENV_SCHEMA.filter((entry) => entry.heldAt?.typed && entry.targets.includes(target)).map((entry) => entry.name);
}

module.exports = { heldFile, heldFolder, heldParts, typedFileKeys };
