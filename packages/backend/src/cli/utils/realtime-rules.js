/**
 * omega's block in a backend's database.rules.json, and the one place that writes it.
 *
 * The file is the brand's; the text between omega's two marker lines is the template's,
 * replaced whole when its version is not RULES_VERSION. A file with no block is left
 * alone with a warning, and the target checks stop the run on it.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { omegaAllRulesRegex } = require('../commands/setup-tests/helpers.js');
const { TEMPLATES_DIR } = require('../../utils/package-root.js');
const { RULES_VERSION } = require('./compile-rules');

// The Realtime Database's rules, at the target root, where firebase.json names them.
const REALTIME_RULES_FILE = 'database.rules.json';

// What a block's open marker carries when the block is today's.
const STAMP = `(v${RULES_VERSION})`;

// What is said of a file with no block: only the brand can say where in its own file it goes.
const NO_BLOCK = `${REALTIME_RULES_FILE} has no "// ========== OMEGA Rules (vX.Y.Z) ==========" block: add the template's block, or delete the file so the next verb writes it`;

/**
 * Bring omega's block in a target's database.rules.json to today's version.
 * @param {object} options
 * @param {string} options.projectDir - The target root.
 * @param {function(string): void} options.warn - Told of a file with no block, which a deploy ships as it stands.
 * @returns {{ created: boolean, changed: boolean }} `created`: there was no file, or an empty one. `changed`: a block of another version was replaced.
 */
function ensureRealtimeRules({ projectDir, warn }) {
  const filePath = path.join(projectDir, REALTIME_RULES_FILE);
  const contents = jetpack.read(filePath) || '';
  const template = jetpack.read(path.join(TEMPLATES_DIR, REALTIME_RULES_FILE)).replace('(v0.0.0)', STAMP);

  if (!contents.trim()) {
    jetpack.write(filePath, template);
    return { created: true, changed: false };
  }

  if (!contents.match(omegaAllRulesRegex)) {
    warn(NO_BLOCK);
    return { created: false, changed: false };
  }

  // Replaced by a function, so a `$` in the rules is never read as a replacement pattern
  const [block] = template.match(omegaAllRulesRegex);
  const current = contents.replace(omegaAllRulesRegex, (found, open) => (open.includes(STAMP) ? found : block));
  const changed = current !== contents;
  if (changed) jetpack.write(filePath, current);

  return { created: false, changed };
}

module.exports = { REALTIME_RULES_FILE, NO_BLOCK, ensureRealtimeRules };
