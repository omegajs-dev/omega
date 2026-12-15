/**
 * How a test entry ends its process: `exitFlushed(code)` exits once both
 * streams flush, so a handle a suite left open cannot hold the process and the
 * run's last lines on a pipe are never cut short.
 */

/**
 * Flush stdout, then stderr, then exit with `code`.
 * @param {number} code - The exit code.
 * @returns {void}
 */
function exitFlushed(code) {
  process.exitCode = code;
  process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));
}

module.exports = { exitFlushed };
