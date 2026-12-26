/**
 * deploy-precheck: web's STEPS before a deploy dispatch, run by the shared
 * `@omega.js/devkit/deploy-precheck`. Web's one step publishes the .env cascade's
 * keys as repo Actions secrets, which the scaffolded workflow's env block reads.
 *
 * It is FATAL on all four frameworks: the runner builds with what it sends, so a
 * refused or half publish stops the deploy instead of dispatching a run that
 * cannot succeed. `--no-secrets` opts out.
 */
const { runDeployPrecheck } = require('@omega.js/devkit/deploy-precheck');
const { publishTargetSecrets } = require('@omega.js/devkit/target-secrets');

// The steps, in order
const STEPS = [
  {
    name: 'push-secrets',
    fatal: true,
    run: ({ projectDir, log, warn, dryRun, env }) => publishTargetSecrets({
      targetDir: projectDir,
      target: 'web',
      logger: { log, warn, error: warn },
      dryRun,
      env,
    }),
  },
];

/**
 * @param {object} input
 * @param {string} input.projectDir - The target root.
 * @param {object} input.options - The parsed CLI options (`secrets: false` = opted out).
 * @param {object} input.logger - `{ log, warn, error }`.
 * @param {boolean} [input.dryRun] - Plan only; handed to every step.
 * @param {object} [input.env] - The environment every step runs in (default: process.env).
 * @returns {Promise<{ skipped: string }|{ ran: string[] }>} The steps that ran, or the opt-out marker.
 */
function deployPrecheck({ projectDir, options, logger, dryRun, env = process.env }) {
  return runDeployPrecheck({ projectDir, framework: '@omega.js/web', options, logger, steps: STEPS, dryRun, env });
}

module.exports = { deployPrecheck };
