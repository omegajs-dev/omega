/**
 * The one refusal of a persona id no account was seeded for, the ids a suite
 * may sign in as named beside it: `http.as()` and the rules client's
 * `asAccount()` both throw it, so a typo never runs a case as somebody else.
 */

/**
 * @param {string} id - The persona id asked for
 * @param {string[]} known - The ids that would have answered
 * @returns {Error} The refusal
 */
function unknownPersona(id, known) {
  return new Error(`Unknown persona "${id}" (personas: ${known.join(', ')})`);
}

module.exports = { unknownPersona };
