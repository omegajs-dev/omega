/**
 * The ONE function that takes a secret out of a text by its value: a service, git or an AI can
 * repeat the key it was sent, and its words go into a log, a summary or a report.
 */
const { escapeRegex } = require('./escape-regex.js');

/**
 * Hide a key in any text, each character as it is, percent-encoded once or more, escaped for
 * JSON, or as an HTML entity, in any case.
 *
 * @param {string} text - A service's words
 * @param {string} [key] - The key as it was sent. One that is missing or empty hides nothing
 * @returns {string} The text with *** in its place
 */
function hideKey(text, key) {
  if (!key) return text;

  const forms = [...key].map((char) => {
    const code = char.codePointAt(0);
    const hex = code.toString(16).padStart(2, '0');
    return `\\\\*(?:${escapeRegex(char)}|%(?:25)*${hex}|u00${hex}|&#x0*${hex};|&#0*${code};)`;
  });

  return text.replace(new RegExp(forms.join(''), 'gi'), '***');
}

module.exports = { hideKey };
