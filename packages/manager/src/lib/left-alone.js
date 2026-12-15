/**
 * The one dim line a reconcile step prints naming what it found on the
 * account and left alone because it is not this brand's to delete. Shared by
 * the edge steps, the campaigns segment sweep and the search property.
 */
const chalk = require('chalk').default;

/**
 * Print the line, when anything was left alone.
 *
 * @param {string[]} names - What was left, each as the step names it
 */
function printLeftAlone(names) {
  if (names.length === 0) return;
  console.log(`      ${chalk.dim(`⊘ Left alone, not this brand's to delete: ${names.join(', ')}`)}`);
}

module.exports = { printLeftAlone };
