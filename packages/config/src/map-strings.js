/**
 * The ONE walk that changes every text in a nested value: lists and plain objects are
 * copied, each entry walked, and anything that is no text comes back as it is. Object keys
 * are never changed and the input is never written to. Each copy is built from entries, so
 * a key named `__proto__` stays an ordinary key.
 */
const { isPlainObject } = require('./merge.js');

/**
 * @param {*} value - A text, a list, a plain object or any other value.
 * @param {(text: string) => string} change - Answers the new text.
 * @returns {*} The copy, every text in it changed.
 */
function mapStrings(value, change) {
  if (typeof value === 'string') {
    return change(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => mapStrings(item, change));
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, change)]));
  }

  return value;
}

module.exports = { mapStrings };
