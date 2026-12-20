/**
 * The dispatcher's ONE camelCase rule: `signed-dir` becomes `signedDir`, the
 * spelling the argv parse mints beside each kebab flag. A stdlib twin of
 * @omega.js/client's text-case `camelCase` (the dispatcher loads no client
 * module); test/commands/argv.test.js pins the two equal.
 */

/**
 * <name> with each dash and the letter or digit after it made one capital.
 *
 * @param {string} name - A kebab-case flag name.
 * @returns {string}
 */
function camelCase(name) {
  return name.replace(/-([a-z0-9])/g, (match, character) => character.toUpperCase());
}

/**
 * The camel twins the parse minted beside the kebab keys of <options>: keys of
 * no flag of their own, which every flag reader skips.
 *
 * @param {object} options - A parsed argv.
 * @returns {Set<string>}
 */
function camelTwins(options) {
  return new Set(Object.keys(options).filter((name) => camelCase(name) !== name).map(camelCase));
}

module.exports = { camelCase, camelTwins };
