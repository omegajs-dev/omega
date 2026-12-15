/**
 * Reconcile the brand root's composed CI workflows: a target dropped from
 * omega.json5 has its `<target>-*.yml` files DELETED on the next walk. It happens
 * HERE because a dropped target's framework never runs again to clean up.
 *
 * LIVE means the config still enables it, not that the dir is on disk: the dir
 * holds human code and stays. Only a file with the GENERATED header AND the
 * composed name goes, so a brand's hand-written workflow is never a candidate.
 */
const chalk = require('chalk').default;

const { reconcileComposedWorkflows } = require('@omega.js/devkit/ci-workflows');

module.exports = async ({ brandRoot, brand, targets, options }) => {
  const dryRun = options?.dryRun || false;

  // LIVE = the brand still declares this dir's NAME (#886), which is the same
  // word the composed workflow files are named for
  const liveTargets = targets
    .filter((entry) => entry.custom || (entry.target && brand.enabledTargets.includes(entry.name)))
    .map((entry) => entry.name);

  const { removed } = reconcileComposedWorkflows({
    brandRoot,
    liveTargets,
    dryRun,
    logger: { log: () => {}, warn: () => {} },
  });

  if (removed.length === 0) {
    console.log(`      ${chalk.green('✓')} Composed workflows match the enabled targets`);
    return null;
  }

  if (dryRun) {
    console.log(`      ${chalk.yellow('[DRY RUN]')} Would remove ${chalk.cyan(removed.length)} composed workflow(s) for dropped targets: ${removed.join(', ')}`);
    return { output: { workflows: { planned: removed.length } } };
  }

  console.log(`      ${chalk.yellow('↺')} Removed ${chalk.bold(removed.length)} composed workflow(s) for dropped targets ${chalk.dim(`(${removed.join(', ')})`)}`);
  return { output: { workflows: { removed: removed.length } } };
};
