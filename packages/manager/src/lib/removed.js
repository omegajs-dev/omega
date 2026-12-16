/**
 * The one dim line a reconcile step prints naming everything it removes,
 * before it writes and in a dry run too. Shared by the edge steps and the
 * campaigns segment sweep.
 */
const chalk = require('chalk').default;

/**
 * Print the line, when anything goes.
 *
 * @param {string[]} names - What goes, each as the step names it
 */
function printRemoved(names) {
  if (names.length === 0) return;
  console.log(`      ${chalk.dim(`− Removing: ${names.join(', ')}`)}`);
}

module.exports = { printRemoved };
