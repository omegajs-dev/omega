const { hideKey } = require('@omega.js/devkit/hide-key');

/**
 * Take the key of a call out of the error it ended in. fetch quotes a header that it cannot send,
 * as with a key that has a line break inside, and the key would stand in the log and the report.
 * @param {Error} error - What the call ended in, changed in place, its causes too
 * @param {string} [key] - The key the call went out with
 * @returns {Error} The same error
 */
function hideKeyInError(error, key) {
  // A header's value is trimmed before it is quoted
  const told = String(key || '').trim();

  for (let one = error; one instanceof Error; one = one.cause) {
    for (const part of ['message', 'stack']) {
      const text = one[part] || '';
      const shown = hideKey(text, told);

      // An aborted call's message is read-only, so a text without the key is left alone
      if (shown !== text) one[part] = shown;
    }
  }

  return error;
}

module.exports = { hideKeyInError };
