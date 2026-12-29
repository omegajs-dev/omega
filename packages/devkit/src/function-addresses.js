/**
 * "Does this project call a function by its raw address?" Such a call goes
 * around Cloudflare, with its firewall, its limits and its logs.
 *
 * REPORT ONLY, never a stop. What to look for and what to name instead stand in
 * function-addresses.json, which the omega plugin's address hook reads too. Its
 * `allow` names a file from omega's root, or a folder, ending in a slash, from a
 * brand's root. Stdlib-only.
 */
const fs = require('node:fs');
const path = require('node:path');
const { collectScriptFiles } = require('./bare-requires.js');
const { MODULE_FILE, stripComments } = require('./load-forms.js');
const LIST = require('./function-addresses.json');

const PATTERNS = LIST.find.map((pattern) => new RegExp(pattern, 'g'));

/**
 * Whether a file is a test, which may name an address it checks.
 *
 * @param {string} file - Its path from the project's root.
 * @returns {boolean}
 */
function isTestFile(file) {
  const folders = file.split(path.sep);
  const name = folders.pop();

  return folders.includes('test') || name.includes('.test.');
}

/**
 * A file's text with its comments blanked, each line where it was: a script's own, and in
 * a page those of the page and of the scripts in it.
 *
 * @param {string} file
 * @param {string} source
 * @returns {string}
 */
function withoutComments(file, source) {
  if (MODULE_FILE.test(file)) return stripComments(source);

  return source
    .replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi, (tag, open, code, close) => `${open}${stripComments(code)}${close}`);
}

/**
 * Every raw function address in a project's sources. Comments do not count.
 *
 * @param {string} root - The project's root.
 * @param {object} [options]
 * @param {string[]} [options.dirs] - The trees to read, relative to root.
 * @returns {Array<{ file: string, line: number, found: string }>} One entry per
 *   place, `file` from the root, in the order of the files.
 */
function collectFunctionAddresses(root, { dirs = ['src', 'hooks'] } = {}) {
  const files = dirs
    .flatMap((dir) => collectScriptFiles(path.join(root, dir), LIST.files))
    .map((filePath) => path.relative(root, filePath))
    .filter((file) => !isTestFile(file));

  return files.flatMap((file) => {
    const code = withoutComments(file, fs.readFileSync(path.join(root, file), 'utf8'));

    return PATTERNS
      .flatMap((pattern) => [...code.matchAll(pattern)])
      .sort((a, b) => a.index - b.index)
      .map((match) => ({ file, line: code.slice(0, match.index).split('\n').length, found: match[0] }));
  });
}

/**
 * The scaffold's address nudge: one warning per place, then once what to use
 * instead. Never an error: work that needs the address has to become a job first.
 *
 * @param {object} input
 * @param {string} input.root - The project's root.
 * @param {function(string): void} input.warn - Warning logger, one call per line.
 * @returns {Array<object>} The findings, as collectFunctionAddresses returns them.
 */
function nudgeFunctionAddresses({ root, warn }) {
  const findings = collectFunctionAddresses(root);
  if (findings.length === 0) return findings;

  for (const { file, line, found } of findings) {
    warn(`${file}:${line}: calls a function by its raw address (${found}), which goes around Cloudflare`);
  }
  for (const line of LIST.instead) warn(line);

  return findings;
}

module.exports = { collectFunctionAddresses, nudgeFunctionAddresses };
