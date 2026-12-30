/**
 * runDeployPrecheck: the shared runner for `omega deploy`'s NETWORK checks, run
 * before the dispatch: `omega-release`, which names a newer omega and moves nothing, each
 * framework's own list, then `stale-secrets`, which deletes the old keys at GitHub.
 *
 *   - `--no-secrets` (parsed as `secrets: false`) skips the whole precheck.
 *   - A throwing step is a warning and the run continues. A step marked `fatal`
 *     rethrows, so the deploy never dispatches: its failure means shipping
 *     something broken (an unsigned mac build).
 *   - A step that answers `failed: [{ key, message }]` (a half publish) failed too.
 *   - A DRY RUN runs the precheck too: each step is a read or a plan under `dryRun`.
 */
const { deleteActionsSecrets, failedKeys } = require('./actions-secrets.js');
const { dryRunLine } = require('./dry-run.js');
const { deletedLine, findStaleSecrets, nothingDeletedLine, staleDeed } = require('./stale-secrets.js');
const { newerRelease, releaseLine } = require('./update.js');

/**
 * The step every target starts with: one line when `omega update` would find a newer omega.
 * @param {string} framework - The target's framework package.
 * @returns {{ name: string, run: function }}
 */
function releaseStep(framework) {
  return {
    name: 'omega-release',
    run: async ({ projectDir, log, env }) => {
      const release = await newerRelease({ dir: projectDir, name: framework, env });
      if (release) log(releaseLine(release, ', which is what this deploy sends out'));
    },
  };
}

// The step every target ends with, once its keys are sent: a refused send has stopped the run
// before it. Not fatal itself, since an old key left at GitHub breaks no deploy
const STALE_STEP = {
  name: 'stale-secrets',
  run: async ({ projectDir, log, warn, dryRun, env }) => {
    const { repo, stale, kept, reason } = findStaleSecrets({ dir: projectDir, env });
    if (kept) warn(kept);
    if (reason) return log(nothingDeletedLine(reason));
    if (stale.length === 0) return undefined;
    if (dryRun) return log(dryRunLine(staleDeed({ repo, stale })));

    const { deleted, failed } = deleteActionsSecrets({ repo, keys: stale, env });
    if (deleted.length > 0) log(deletedLine({ repo, stale: deleted }));

    return { failed };
  },
};

/**
 * @param {object} input
 * @param {string} input.projectDir - The target root.
 * @param {string} input.framework - The target's framework package (e.g. '@omega.js/web').
 * @param {object} [input.options] - The parsed CLI options (`secrets: false` = opted out).
 * @param {object} input.logger - `{ log, warn, error }`.
 * @param {boolean} [input.dryRun] - Plan only; handed to every step.
 * @param {object} [input.env] - The environment, handed to every step (default: process.env).
 * @param {Array<{ name: string, run: function, fatal?: boolean }>} input.steps - The framework's step list.
 * @returns {Promise<{ skipped: string }|{ ran: string[] }>} The steps that ran, or the opt-out marker.
 */
async function runDeployPrecheck({ projectDir, framework, options, logger, steps, dryRun, env = process.env }) {
  // The parse turns `--no-secrets` into `secrets: false` (src/argv.js).
  if (options && options.secrets === false) {
    logger.log('Skipping the network prechecks (--no-secrets)');
    return { skipped: 'opt-out' };
  }

  const log = (line) => logger.log(line);
  const warn = (line) => logger.warn(line);
  const ran = [];

  for (const step of [releaseStep(framework), ...steps, STALE_STEP]) {
    try {
      const answer = await step.run({ projectDir, log, warn, dryRun: dryRun === true, env });
      if (answer?.failed?.length) throw new Error(failedKeys(answer.failed));
      ran.push(step.name);
    } catch (e) {
      // A stop is the run's end, whatever the step
      if (e.stopped) throw e;

      // A FATAL step guards something the deploy would otherwise ship broken:
      // it stops the run instead of narrating it.
      if (step.fatal) {
        throw new Error(`${step.name} failed during the deploy precheck: ${e.message}`);
      }

      // Everything else REPORTS; the deploy is the caller's decision.
      warn(`${step.name} failed during the deploy precheck (non-fatal): ${e.message}`);
    }
  }

  return { ran };
}

module.exports = { runDeployPrecheck };
