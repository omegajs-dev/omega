/**
 * How a test harness app ends its run (test/harness/*-entry.js, utils/boot-harness.js):
 * flush stdout and stderr, run the `exit` listeners, then end the process at once.
 * Electron's app.exit(), which it also installs as process.exit, first waits on the
 * profile's shutdown work (database commits, macOS backup-exclusion lookups); on a
 * busy machine that holds a fresh test profile 1-60s, and the next launch wipes it anyway.
 */

/**
 * End this app with `code` once every line it wrote is out.
 * @param {number} code - The exit code.
 * @returns {Promise<void>} Never settles: the process ends.
 */
async function endRun(code) {
  await Promise.all([process.stdout, process.stderr].map((stream) => new Promise((resolve) => stream.write('', resolve))));
  process.exitCode = code;
  process.emit('exit', code);
  // Node's own exit, under the process.exit Electron replaces with app.exit.
  process.reallyExit(code);
}

module.exports = { endRun };
