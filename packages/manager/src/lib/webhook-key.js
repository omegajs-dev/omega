/**
 * The key a webhook's address holds, kept out of every line, summary and run file: the ONE
 * copy for each service that hands a provider such an address (payment, campaigns, newsletter).
 */
const { escapeRegex } = require('@omega.js/devkit/escape-regex');

/**
 * Hide the key of a webhook's address in any text that holds one, the ONLY form safe to print:
 * the address itself, or a provider's answer that repeats it as it is, percent-encoded or
 * inside JSON. Where the end of the key is not sure, more of the text is hidden.
 *
 * @param {string} text - An address, or a message
 * @returns {string} The text with key=***
 */
function redactWebhookUrl(text) {
  return text.replace(/((?:[?&;]|%3F|%26|\\u0026)key(?:=|%3D))(?:\\\/|[^&\s"'<>\\])+/gi, '$1***');
}

/**
 * Hide a key in any text by its value, each character as it is, percent-encoded once or
 * more, escaped for JSON, or as an HTML entity, in any case. The edge key goes through it too.
 *
 * @param {string} text - A service's words
 * @param {string} key - The key as it was sent
 * @returns {string} The text with *** in its place
 */
function hideKey(text, key) {
  const forms = [...key].map((char) => {
    const code = char.codePointAt(0);
    const hex = code.toString(16).padStart(2, '0');
    return `\\\\*(?:${escapeRegex(char)}|%(?:25)*${hex}|u00${hex}|&#x0*${hex};|&#0*${code};)`;
  });

  return text.replace(new RegExp(forms.join(''), 'gi'), '***');
}

/**
 * Make a provider's call on a webhook, with the key of its address hidden in the refusal: by
 * its value, since a provider may give it back apart from the address, and by the address.
 *
 * @param {string} url - The webhook's address, with its key
 * @param {Function} call - The writing call
 * @returns {Promise<*>} What `call` gave
 * @throws {Error} The provider's own error, safe to print
 */
async function hidingKey(url, call) {
  try {
    return await call();
  } catch (error) {
    const [, key] = url.match(/[?&]key=([^&]+)/) || [];
    const message = key ? hideKey(error.message, key) : error.message;
    error.message = redactWebhookUrl(message);
    throw error;
  }
}

module.exports = { redactWebhookUrl, hideKey, hidingKey };
