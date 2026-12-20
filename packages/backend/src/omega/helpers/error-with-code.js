/**
 * The one builder of an Error carrying a `code`. A leaf that requires nothing,
 * so the runtime, the CLI and the test library all load it without a cycle.
 */

/**
 * @param {string} message - The error's message.
 * @param {number|string} code - An HTTP status the responder answers with (400 a
 *   caller's or config fault, 500 a server fault), or a named code a caller matches on.
 * @returns {Error} The error, its `code` set.
 */
function errorWithCode(message, code) {
  const error = new Error(message);
  error.code = code;

  return error;
}

module.exports = { errorWithCode };
