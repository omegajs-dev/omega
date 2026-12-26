/**
 * The one reader of a JSON settings file that a person writes too (`.claude/settings.json`,
 * `.workkit/settings.json`): its writers keep every key that is not theirs, so they read it first.
 */
const jetpack = require('fs-jetpack');

/**
 * Read a JSON settings file.
 *
 * @param {string} file - Absolute path
 * @returns {{ exists: boolean, settings: * }} - An empty object with no file, and null for a text that is not JSON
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

module.exports = { readSettings };
