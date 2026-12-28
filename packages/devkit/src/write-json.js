/**
 * The ONE JSON writer: two-space indent and one trailing newline, so every
 * manifest, lock and record the family writes ends the way editors and git
 * expect. A writer that calls JSON.stringify itself is a defect. A file two runs
 * can write at once goes through `replaceJson`, so no reader meets half of it, and one
 * that holds a secret through `replacePrivateJson`.
 */

const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

/**
 * The exact text `writeJson` puts on disk, for a caller that compares before
 * it writes (an idempotent writer leaves a settled file alone).
 *
 * @param {*} value - What to serialize.
 * @returns {string} Two-space JSON plus one trailing newline.
 */
function formatJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Write `value` to `file` as formatted JSON.
 *
 * @param {string} file - Where to write.
 * @param {*} value - What to write.
 * @param {object} [options] - fs-jetpack's write options: `mode`, applied when
 *   the file is created.
 * @returns {void}
 */
function writeJson(file, value, options) {
  jetpack.write(file, formatJson(value), options);
}

/**
 * Replace `file` with `value` as formatted JSON, whole or not at all. A failed write
 * throws, leaves the old file as it was and drops its own.
 *
 * @param {string} file - Where to write.
 * @param {*} value - What to write.
 * @param {object} [options] - writeJson's. The file is always a new one, so a `mode`
 *   holds whatever the old file had.
 * @returns {void}
 */
function replaceJson(file, value, options) {
  // The process id names the run's own file: jetpack's `atomic` write gives every run one name.
  const temp = `${file}.${process.pid}.tmp`;

  try {
    writeJson(temp, value, options);
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * `replaceJson` for a file that holds a secret: only this user may read it, and look into its
 * folder, whatever either was before.
 *
 * @param {string} file - Where to write.
 * @param {*} value - What to write.
 * @returns {void}
 */
function replacePrivateJson(file, value) {
  const folder = path.dirname(file);

  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  // mkdir's mode is for a folder it makes, so one that was there is tightened too
  fs.chmodSync(folder, 0o700);
  replaceJson(file, value, { mode: 0o600 });
}

module.exports = { writeJson, replaceJson, replacePrivateJson, formatJson };
