/**
 * A scratch entry module for loadModule, the way an esbuild `stdin` entry reads:
 * `contents` whose relative imports name files in `resolveDir`. One entry
 * re-exporting several framework files bundles them over ONE copy of what they
 * share, which loading each file alone would not.
 */
const fs = require('node:fs');
const path = require('node:path');
const { mkTmp } = require('@omega.js/web/test');

// A relative specifier after `from`, in either quote.
const RELATIVE_FROM = /(from\s+)(['"])(\.{1,2}\/[^'"]+)\2/g;

/**
 * Write the entry, its relative specifiers made absolute against `resolveDir`.
 * @param {string} resolveDir - the folder the relative imports name files in
 * @param {string} contents - the entry's source
 * @returns {string} the entry's file, in a scratch folder removed at exit
 */
function entryModule(resolveDir, contents) {
  const file = path.join(mkTmp('omega-entry-module-'), 'entry.js');
  const source = contents.replace(RELATIVE_FROM, (match, from, quote, specifier) => `${from}${JSON.stringify(path.join(resolveDir, specifier))}`);

  fs.writeFileSync(file, source);
  return file;
}

module.exports = { entryModule };
