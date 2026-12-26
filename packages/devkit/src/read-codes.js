/**
 * The ONE reader of the character codes HTML is written with: `&amp;` is `&`. The
 * website's page reader, the backend's mail links and its mail capture read through it.
 * Needs `markdown-it`, which its host declares.
 */
const markdownIt = require('markdown-it');

// A character written as a code, such as `&amp;` or `&#38;`. markdown-it holds the
// whole table of the named ones.
const CHARACTER_CODE = /&(?:[a-z][a-z\d]*|#\d+|#x[\da-f]+);/gi;
const { unescapeAll } = markdownIt().utils;

/**
 * A value as a browser reads it.
 *
 * @param {string} value - The value as it stands in the HTML.
 * @returns {string}
 */
function readCodes(value) {
  return value.includes('&') ? value.replace(CHARACTER_CODE, (code) => unescapeAll(code)) : value;
}

module.exports = { readCodes };
