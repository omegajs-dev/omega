/**
 * put-back: the one rule for undoing a write of omega's to a file a person has too. It goes back only
 * while it holds what omega left in it: anything else was saved by somebody meanwhile, and stays.
 */
const jetpack = require('fs-jetpack');

/** What a file holds, null where there is none. */
const textOf = (file) => jetpack.read(file) ?? null;

/**
 * Put a file back as it was ahead of omega's write.
 * @param {string} file - Its path.
 * @param {object} options
 * @param {string|null} options.original - Its text ahead of the write, null for no file.
 * @param {function(string|null): boolean} options.isOurs - Whether a text it holds now is one omega's run left there.
 * @returns {boolean} False for a file that stays as somebody saved it, which the caller says.
 */
function putBackFile(file, { original, isOurs }) {
  const held = textOf(file);
  if (held === original) return true;
  if (!isOurs(held)) return false;

  if (original === null) jetpack.remove(file);
  else jetpack.write(file, original);
  return true;
}

module.exports = { textOf, putBackFile };
