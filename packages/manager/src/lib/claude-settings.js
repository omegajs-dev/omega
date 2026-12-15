/**
 * Brand Claude settings: every session in a brand turns the omega plugin on.
 * The committed `.claude/settings.json` carries `omega@omega` on and declares
 * no marketplace, so a brand never moves the machine's `omega` record; the
 * private `.claude/settings.local.json` carries no omega key. Every other key
 * is kept, a correct file is not rewritten, and a file that does not parse is
 * never overwritten.
 */
const { join } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const jetpack = require('fs-jetpack');
const { writeJson } = require('@omega.js/devkit/write-json');

// Posix spellings: the .gitignore line reads LOCAL_SETTINGS_FILE as is.
const SETTINGS_FILE = '.claude/settings.json';
const LOCAL_SETTINGS_FILE = '.claude/settings.local.json';
const MARKETPLACE_KEY = 'extraKnownMarketplaces';
const PLUGIN_KEY = 'enabledPlugins';
const PLUGIN_NAME = 'omega';
const MARKETPLACE_NAME = 'omega';
const PLUGIN_ID = `${PLUGIN_NAME}@${MARKETPLACE_NAME}`;
const PLUGIN_REPO = 'omegajs-dev/omega';
// The published manifest and the plugin folder: all a machine needs to fetch.
const SPARSE_PATHS = ['.claude-plugin', 'agent-plugins/claude'];

/**
 * Read a JSON settings file.
 *
 * @param {string} file - Absolute path
 * @returns {{ exists: boolean, settings: object|null }} - settings is null when the text is not JSON
 */
function readSettings(file) {
  const raw = jetpack.read(file);
  if (raw === undefined) {
    return { exists: false, settings: {} };
  }
  try {
    return { exists: true, settings: JSON.parse(raw) };
  } catch {
    // A consumer's own malformed file: an expected external condition, and
    // never ours to overwrite. The caller reports it.
    return { exists: true, settings: null };
  }
}

function writeSettings(file, settings) {
  writeJson(file, settings);
}

// The marketplace a plugin key names: `<plugin>@<marketplace>`.
const marketplaceOf = (id) => id.slice(id.lastIndexOf('@') + 1);

/**
 * The settings with every omega key taken out: the `omega` marketplace, the
 * plugin under any marketplace (`omega@<name>`), and each marketplace such a
 * key names while no other plugin key, on or off, still names it. Each
 * object left empty is dropped.
 *
 * @param {object} settings - The parsed file
 * @returns {object} - A new object; every other key kept
 */
function withoutOmega(settings) {
  const marketplaces = { ...(settings[MARKETPLACE_KEY] || {}) };
  const plugins = { ...(settings[PLUGIN_KEY] || {}) };
  delete marketplaces[MARKETPLACE_NAME];
  const omegaIds = Object.keys(plugins).filter((key) => key.startsWith(`${PLUGIN_NAME}@`));
  omegaIds.forEach((id) => delete plugins[id]);
  const stillNamed = new Set(Object.keys(plugins).map(marketplaceOf));
  for (const id of omegaIds) {
    const name = marketplaceOf(id);
    if (!stillNamed.has(name)) {
      delete marketplaces[name];
    }
  }

  const next = { ...settings, [MARKETPLACE_KEY]: marketplaces, [PLUGIN_KEY]: plugins };
  for (const key of [MARKETPLACE_KEY, PLUGIN_KEY]) {
    if (Object.keys(next[key]).length === 0) {
      delete next[key];
    }
  }
  return next;
}

/**
 * The settings with `omega@omega` on as the one omega key.
 *
 * @param {object} settings - The parsed file
 * @returns {object}
 */
function withPlugin(settings) {
  const next = withoutOmega(settings);
  return { ...next, [PLUGIN_KEY]: { ...(next[PLUGIN_KEY] || {}), [PLUGIN_ID]: true } };
}

/**
 * The committed file turns the plugin on.
 *
 * @returns {'created'|'healed'|'present'|'invalid'}
 */
function ensureCommitted(brandRoot, dryRun) {
  const file = join(brandRoot, SETTINGS_FILE);
  const { exists, settings } = readSettings(file);
  if (settings === null) {
    return 'invalid';
  }

  const next = withPlugin(settings);
  if (exists && isDeepStrictEqual(next, settings)) {
    return 'present';
  }
  if (!dryRun) {
    writeSettings(file, next);
  }
  return exists ? 'healed' : 'created';
}

/**
 * The private file carries no omega key. A file left empty is removed.
 *
 * @returns {'removed'|'absent'|'invalid'}
 */
function ensureLocal(brandRoot, dryRun) {
  const file = join(brandRoot, LOCAL_SETTINGS_FILE);
  const { settings } = readSettings(file);
  if (settings === null) {
    return 'invalid';
  }

  const next = withoutOmega(settings);
  if (isDeepStrictEqual(next, settings)) {
    return 'absent';
  }
  if (!dryRun) {
    if (Object.keys(next).length === 0) {
      jetpack.remove(file);
    } else {
      writeSettings(file, next);
    }
  }
  return 'removed';
}

/**
 * Ensure both brand settings files carry the omega plugin as they should.
 *
 * @param {string} brandRoot - Absolute brand monorepo root
 * @param {{ dryRun?: boolean }} [options] - dryRun: the same verdicts, nothing written
 * @returns {{ committed: 'created'|'healed'|'present'|'invalid', local: 'removed'|'absent'|'invalid' }}
 */
function ensureClaudeSettings(brandRoot, { dryRun = false } = {}) {
  return {
    committed: ensureCommitted(brandRoot, dryRun),
    local: ensureLocal(brandRoot, dryRun),
  };
}

/**
 * The warning for a settings file that does not parse, by what the writer
 * needed to do there.
 *
 * @param {string} file - SETTINGS_FILE or LOCAL_SETTINGS_FILE
 * @returns {string}
 */
function invalidWarning(file) {
  const need = file === LOCAL_SETTINGS_FILE ? 'its omega entries can be removed' : 'the omega plugin can be set there';
  return `${file} is not valid JSON: fix it so ${need}`;
}

module.exports = {
  SETTINGS_FILE,
  LOCAL_SETTINGS_FILE,
  MARKETPLACE_NAME,
  PLUGIN_ID,
  PLUGIN_REPO,
  SPARSE_PATHS,
  ensureClaudeSettings,
  invalidWarning,
};
