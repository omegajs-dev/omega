/**
 * deploy-precheck: backend's STEPS for the network half of `omega deploy`; the
 * loop is `@omega.js/devkit/deploy-precheck`. `--no-secrets` skips them all.
 *
 *   verify-deploy-roles  soft: predicts the runner's own IAM failure
 *   push-secrets         FATAL: the composed target env plus the service-account
 *                        key, as repo Actions secrets. The runner deploys with
 *                        what this sends, so a half publish stops the deploy
 */
const { runDeployPrecheck } = require('@omega.js/devkit/deploy-precheck');
const { publishTargetSecrets } = require('@omega.js/devkit/target-secrets');
const { verifyDeployRoles } = require('./deploy-roles');

// The steps, in order
const STEPS = [
  {
    name: 'verify-deploy-roles',
    run: ({ projectDir, log, warn, env }) => verifyDeployRoles({ targetDir: projectDir, logger: { log, warn }, env }),
  },
  {
    name: 'push-secrets',
    fatal: true,
    run: ({ projectDir, log, warn, dryRun, env }) => publishTargetSecrets({
      targetDir: projectDir,
      target: 'backend',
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
 * @param {object} [input.env] - The environment, handed to every step (default: process.env).
 * @returns {Promise<{ skipped: string }|{ ran: string[] }>} The steps that ran, or the opt-out marker.
 */
function deployPrecheck({ projectDir, options, logger, dryRun, env = process.env }) {
  return runDeployPrecheck({ projectDir, framework: '@omega.js/backend', options, logger, steps: STEPS, dryRun, env });
}

module.exports = { deployPrecheck };
