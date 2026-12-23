/**
 * The ONE JSON writer: two-space indent and one trailing newline, so every
 * manifest, lock and record the family writes ends the way editors and git
 * expect. A writer that calls JSON.stringify itself is a defect. A file two runs
 * can write at once goes through `replaceJson`, so no reader meets half of it.
 */

const fs = require('node:fs');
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

module.exports = { writeJson, replaceJson, formatJson };
