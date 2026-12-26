/**
 * The ONE regex escape: a literal string made safe to drop into a `RegExp`, so
 * it matches itself and nothing else. Every source and test that builds a
 * pattern around a literal imports it from here.
 *
 * Hand-written, not `RegExp.escape`: that one writes the first letter as a code
 * (`foo` is `\x66oo`), so a printed pattern cannot be read. Stdlib-only (no
 * imports at all), so every host can vendor it.
 */

/**
 * <text> with every regex metacharacter escaped.
 *
 * @param {string} text - The literal to match.
 * @returns {string}
 */
function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = { escapeRegex };
