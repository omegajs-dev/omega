/**
 * The ONE home of the casing rules that turn an id or a word into display text
 * or a key. Each rule is its own function, named for what it does, and every
 * caller in @omega.js/web, @omega.js/backend, @omega.js/manager,
 * @omega.js/template-kit and this package imports it. The hyphen-only rule
 * stays its own function (`kebabTitle`), so no displayed title moves to
 * another rule.
 */

/**
 * Refuse anything but a string, naming the rule: nothing is stringified, so an
 * absent value fails where it is passed instead of printing "Undefined".
 *
 * @param {string} rule - The rule's name
 * @param {*} text - What the rule was handed
 */
function assertString(rule, text) {
  if (typeof text !== 'string') {
    throw new TypeError(`${rule} takes a string, got ${typeof text}`);
  }
}

/**
 * The first character up, the rest exactly as written ('iOS' reads "IOS").
 *
 * @param {string} text
 * @returns {string}
 */
export function upperFirst(text) {
  assertString('upperFirst', text);

  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Every space-separated word: the first character up, the rest down. Every
 * space is kept as written, and a hyphen or underscore is part of its word
 * ('growth-hacks' reads "Growth-hacks").
 *
 * @param {string} text
 * @returns {string}
 */
export function titleCase(text) {
  assertString('titleCase', text);

  return text
    .split(' ')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Every run of whitespace, `_` and `-` is one word break and the edges are
 * trimmed, then `titleCase` ('work__life--balance ' reads "Work Life Balance").
 *
 * @param {string} text
 * @returns {string}
 */
export function humanize(text) {
  assertString('humanize', text);

  return titleCase(text.split(/[\s_-]+/).filter(Boolean).join(' '));
}

/**
 * Every `-` is a word break, written as one space, and every word gets its
 * first character up with the rest as written; an underscore or a space is
 * part of its word ('API-reference' reads "API Reference").
 *
 * @param {string} text
 * @returns {string}
 */
export function kebabTitle(text) {
  assertString('kebabTitle', text);

  return text
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * Words break at every run of whitespace, `_` and `-`, and before an uppercase
 * letter that follows a lowercase letter or a digit. Every word goes down, the
 * words join with one space, and the first character goes up
 * ('maxStoredMessages' reads "Max stored messages").
 *
 * @param {string} text
 * @returns {string}
 */
export function sentenceCase(text) {
  assertString('sentenceCase', text);

  const words = text
    .replace(/([\p{Ll}\p{Nd}])(\p{Lu})/gu, '$1 $2')
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());

  return upperFirst(words.join(' '));
}

/**
 * Every `-` followed by a lowercase letter or a digit goes, and that character
 * goes up; the rest stays as written ('signed-dir' reads "signedDir"). The
 * devkit argv parse keeps a stdlib twin, pinned to this rule by its test.
 *
 * @param {string} text
 * @returns {string}
 */
export function camelCase(text) {
  assertString('camelCase', text);

  return text.replace(/-([a-z0-9])/g, (match, char) => char.toUpperCase());
}
