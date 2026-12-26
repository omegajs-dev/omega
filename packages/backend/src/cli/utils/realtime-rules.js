/**
 * omega's block in a backend's database.rules.json, and the one place that writes it.
 *
 * The file is the brand's; the text between omega's two marker lines is the template's,
 * replaced whole when its version is not RULES_VERSION. A file with a fault only the brand
 * can mend is left alone with a warning, and the target checks stop the run on it.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { omegaAllRulesRegex } = require('../commands/setup-tests/helpers.js');
const { TEMPLATES_DIR } = require('../../utils/package-root.js');
const { RULES_VERSION, skipNonCode } = require('./compile-rules');

// The Realtime Database's rules, at the target root, where firebase.json names them.
const REALTIME_RULES_FILE = 'database.rules.json';

// What a block's open marker carries when the block is today's.
const STAMP = `(v${RULES_VERSION})`;

// What is said of a file with no block: only the brand can say where in its own file it goes.
const NO_BLOCK = `${REALTIME_RULES_FILE} has no "// ========== OMEGA Rules (vX.Y.Z) ==========" block: add the template's block, or delete the file so the next verb writes it`;

/**
 * The names right under `rules`, each with where it starts. Read off the text: JSON5 refuses
 * the line breaks in omega's own rules, and of two equal names it keeps the last in silence.
 * @param {string} contents - The whole file.
 * @returns {Array<{ name: string, index: number }>}
 */
function ruleNames(contents) {
  const names = [];
  // The name each open brace or bracket stands under, the file's own brace first
  const open = [];
  let lastString;

  for (let i = 0; i < contents.length; i++) {
    const skip = skipNonCode(contents, i);
    if (skip !== -1) {
      if (contents[i] !== '/') lastString = { name: contents.slice(i + 1, skip - 1), index: i };
      i = skip - 1;
      continue;
    }

    const char = contents[i];
    if (char === '{' || char === '[') {
      open.push(lastString?.name);
    } else if (char === '}' || char === ']') {
      open.pop();
    } else if (char === ':' && open.length === 2 && open[1] === 'rules') {
      names.push(lastString);
    }
  }

  return names;
}

/**
 * What is wrong with a database.rules.json that only the brand can mend: no block of omega's,
 * or a rule of omega's block that the brand's part holds too.
 * @param {string} contents - The whole file.
 * @returns {string} What the brand is told, a sentence per doubled name; empty when nothing is wrong.
 */
function realtimeRulesFault(contents) {
  const [block] = contents.matchAll(omegaAllRulesRegex);
  if (!block) return NO_BLOCK;

  const names = ruleNames(contents);
  const isInBlock = ({ index }) => index > block.index && index < block.index + block[0].length;
  const own = new Set(names.filter((rule) => !isInBlock(rule)).map(({ name }) => name));

  return names
    .filter((rule) => isInBlock(rule) && own.has(rule.name))
    .map(({ name }) => `${REALTIME_RULES_FILE} holds "${name}" twice, in omega's block and outside it, and Firebase refuses such a file: take your own out, or give it another name`)
    .join('. ');
}

/**
 * Bring omega's block in a target's database.rules.json to today's version.
 * @param {object} options
 * @param {string} options.projectDir - The target root.
 * @param {function(string): void} options.warn - Told what is wrong with the file, which a deploy ships as it stands.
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

  // Replaced by a function, so a `$` in the rules is never read as a replacement pattern
  const [block] = template.match(omegaAllRulesRegex);
  const current = contents.replace(omegaAllRulesRegex, (found, open) => (open.includes(STAMP) ? found : block));
  const changed = current !== contents;
  if (changed) jetpack.write(filePath, current);

  // Read after the block is today's, which may be what doubled a name
  const fault = realtimeRulesFault(current);
  if (fault) warn(fault);

  return { created: false, changed };
}

module.exports = { REALTIME_RULES_FILE, realtimeRulesFault, ensureRealtimeRules };
