/**
 * The one refusal of a write whose file somebody changed since the caller read it: both
 * makers of `files` (index.js) ask it right before they write.
 */
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

/**
 * @param {string} [read] - The file's sha as the caller read it. None for a caller that read no file.
 * @param {string} [now] - Its sha where the write lands, none for a file that is gone.
 * @throws {Error} A `code: 409` error when the two differ.
 */
function assertUnchanged(read, now) {
  if (read && read !== now) {
    throw errorWithCode('The post was changed meanwhile: read it again, then send the edit once more', 409);
  }
}

module.exports = { assertUnchanged };
