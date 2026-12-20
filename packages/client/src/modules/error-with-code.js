/**
 * The ONE builder of an Error carrying a `code`, for every package. A leaf that
 * imports nothing, so a page bundle, the backend's boot, a CLI and a test library
 * all load it.
 */

/**
 * @param {string} message - The error's message.
 * @param {number|string} code - An HTTP status (one the backend's responder answers
 *   with: 400 a caller's or config fault, 500 a server fault; or one a server
 *   answered), or a named code a caller matches on.
 * @returns {Error} The error, its `code` set.
 */
export function errorWithCode(message, code) {
  const error = new Error(message);
  error.code = code;

  return error;
}
