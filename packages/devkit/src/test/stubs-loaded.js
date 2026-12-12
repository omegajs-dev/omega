/**
 * Refuse a stub that sits on a copy of a module the verb never loads, before
 * the verb runs: such a stub leaves the real step to run, the network included.
 * The verb destructures its imports at load, so each patched module must be one
 * the verb file requires itself.
 */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');

/**
 * Every file the verb requires, resolved from the verb's own file: the copies
 * its calls really reach. The file is read, never loaded.
 * @param {string} verbFile - The verb's absolute path.
 * @returns {Set<string>} The resolved files.
 */
function verbModules(verbFile) {
  const verbRequire = createRequire(verbFile);
  const specifiers = [...fs.readFileSync(verbFile, 'utf8').matchAll(/require\('([^']+)'\)/g)].map(([, specifier]) => specifier);
  return new Set(specifiers.map((specifier) => verbRequire.resolve(specifier)));
}

/**
 * @param {string} verbFile - The verb's absolute path.
 * @param {object[]} modules - The export objects the suite patches stubs onto.
 */
function assertStubsLoaded(verbFile, modules) {
  const loaded = verbModules(verbFile);
  for (const module of modules) {
    const file = Object.keys(require.cache).find((each) => require.cache[each].exports === module);
    assert.ok(loaded.has(file), `a stub sits on ${file || 'an object no file loaded'}, a copy ${verbFile} never loads`);
  }
}

module.exports = { assertStubsLoaded };
