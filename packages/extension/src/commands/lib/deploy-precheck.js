/**
 * deploy-precheck: the extension's steps for `omega deploy`'s network half, run
 * before the dispatch. The runner is `@omega.js/devkit/deploy-precheck`.
 *
 * - push-secrets: the composed target env into GitHub Actions secrets. FATAL,
 *   since the dispatched publish reads what it sends.
 *
 * `--no-secrets` skips the whole precheck, not only the secrets.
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
      target: 'extension',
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
  return runDeployPrecheck({ projectDir, framework: '@omega.js/extension', options, logger, steps: STEPS, dryRun, env });
}

module.exports = { deployPrecheck };
