/**
 * A Linux kernel reports a crashed process as gone only once its whole memory is
 * written to the system's crash collector, which can take minutes for a browser page.
 * `emptyCores()` leaves the kernel no memory to write.
 */

const fs = require('fs');

const LOG_TAG = '[@omega.js/devkit:empty-cores]';

// Which memory a crash of this process writes out. Every process it starts takes the same setting.
const CORE_FILTER = '/proc/self/coredump_filter';

/**
 * Leave a crash of any process this one starts from now on no memory to write out.
 * A system with no such file (macOS, Windows, a Linux that writes none) needs nothing,
 * and one that blocks the write keeps its own setting: the launch still goes on.
 * @param {object} [options]
 * @param {string} [options.file] - The setting's file.
 * @returns {void}
 */
function emptyCores({ file = CORE_FILTER } = {}) {
  if (!fs.existsSync(file)) return;

  try {
    fs.writeFileSync(file, '0');
  } catch (e) {
    console.warn(`${LOG_TAG} could not turn off this system's crash memory dump, so a page that crashes may be reported late: ${e.message}`);
  }
}

module.exports = { emptyCores };
