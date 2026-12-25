/**
 * Delete the derived files the brand's current sources do not name.
 * Last operation in the service on purpose: everything this walk generated is
 * already on disk, so what remains inside the operations' output dirs and is
 * not in the derived set is a leftover of an older shape — a dropped logo
 * source's ladders, a removed PSD's exports, a hand-dropped stray.
 */
const chalk = require('chalk').default;

const { reconcileAssets } = require('../lib/reconcile.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');

module.exports = async function writeReconcile(context) {
  const { brandRoot, companyRoot, outDir, options } = context;
  const dryRun = options?.dryRun || false;

  const { removed } = reconcileAssets({ brandRoot, companyRoot, outDir, dryRun, env: options?.env });

  if (removed.length === 0) {
    console.log(`      ${chalk.green('✓')} No leftovers ${chalk.dim('(.omega/assets/ matches the brand\'s sources)')}`);
    return { output: { reconcile: { removed: 0 } } };
  }

  if (dryRun) {
    return dryRunPlan(
      `remove ${removed.length} file(s) the sources no longer derive: ${removed.join(', ')}`,
      { output: { reconcile: { planned: removed.length } } },
    );
  }

  console.log(`      ${chalk.yellow('↺')} Removed ${chalk.bold(removed.length)} file(s) the sources no longer derive ${chalk.dim(`(${removed.join(', ')})`)}`);
  return { output: { reconcile: { removed: removed.length } } };
};
