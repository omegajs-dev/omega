/**
 * deploy-dispatch: the end every dispatched deploy shares, on all four targets: the
 * dispatch, the dry run's plan, the run followed to its verdict, and the record of one
 * that ended well. A file of its own, because the backend's server loads `deploy.js` for
 * an admin publish and has no use for a run follower.
 * The contract: docs/shared/deploys.md § The verb.
 */

// Libraries
const { targetNameFromDir } = require('@omega.js/config');
const { deployViaDispatch, laneLabel, resolveToken } = require('./deploy.js');
const { followRun } = require('./deploy-follow.js');
const { recordDeploy } = require('./deploy-record.js');
const { dryRunLine } = require('./dry-run.js');

/**
 * Dispatch a target's workflow, then print the plan of a dry run, or follow its run and record a deploy that ended well.
 * @param {object} options - `owner`, `repo` and `workflow`, as `dispatchTarget` answers them; `dir`, the target's folder;
 *   `ref`, `inputs`, `dryRun` and `env`, as `deployViaDispatch` takes them; `logger`, with `log` and `warn`.
 * @param {string} options.type - The target's type, the record's name for a target used alone: in a brand it is the folder's.
 * @param {string} options.does - What CI does with it, the sentence the `Dispatched` line ends on.
 * @param {string} [options.snapshot] - The sha a brand-root deploy pushed once for all its targets. Nobody types it.
 * @param {Function} [options.fetchFn] - Injectable fetch; `steps` and `sleepFn` are the seams of the dispatch and the follower (tests).
 * @returns {Promise<{ dispatched: boolean, conclusion: string|null }>} `conclusion` is the run's, null on a dry run.
 * @throws {Error} For a refused dispatch, and for a run that ends as anything but a success, so the verb's exit code is the run's.
 */
async function dispatchAndFollow(options) {
  const { type, does, workflow, owner, repo, dir, ref, inputs, snapshot, dryRun, logger, env, fetchFn, steps, sleepFn } = options;

  // Read BEFORE the dispatch: it tells the follower this run from the one before it.
  const since = new Date();
  const { plan, dispatched, lane, sha } = await deployViaDispatch({ workflow, owner, repo, dir, ref, inputs, snapshot, dryRun, logger, env, fetchFn, steps });

  if (!dispatched) {
    logger.log(dryRunLine(`send ${plan.method} ${plan.url} (${laneLabel(lane)})`));
    logger.log(`  body: ${JSON.stringify(plan.body)}`);
    logger.log(`  then watch: ${plan.runsUrl}`);
    return { dispatched, conclusion: null };
  }

  logger.log(`Dispatched ${workflow} (${laneLabel(lane, sha)}): ${does}`);
  logger.log(`Watch: ${plan.runsUrl}`);

  // The run must be building the tree this deploy pushed. A brand with no repo
  // snapshots nothing, so there is no sha and that check is off.
  const { conclusion } = await followRun({ owner, repo, workflow, since, headSha: sha, token: resolveToken({ env }), logger, fetchFn, sleepFn });

  // Only now is anything live: a record of a run that failed would pass for a deploy
  recordDeploy({ dir, target: targetNameFromDir(dir) || type, detail: { method: 'dispatch' } });

  return { dispatched, conclusion };
}

module.exports = { dispatchAndFollow };
