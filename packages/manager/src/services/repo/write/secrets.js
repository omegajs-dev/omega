/**
 * Every target's composed `.env` set, published as the SOURCE repo's Actions
 * secrets, so a brand can be brought current without deploying anything. The
 * publisher is devkit's, the one every deploy precheck calls
 * (`@omega.js/devkit/target-secrets`).
 *
 * A REFUSAL (a key this brand's config requires that the cascade cannot value, or a
 * signing key whose path names no file) is an error and nothing is sent for that
 * target: half a signing set on a runner is a green build nobody can install. A key
 * `gh` refuses is an error too, the rest of that target's keys sent. Either way the
 * next target is still tried.
 */
const chalk = require('chalk').default;
const { failedKeys } = require('@omega.js/devkit/actions-secrets');
const { publishTargetSecrets } = require('@omega.js/devkit/target-secrets');

module.exports = async function ensureSecrets(context) {
  const { targets = [], options = {} } = context;

  // The same mapping every target-shaped operation uses: a dir the brand maps
  // to a framework. A CUSTOM target has no schema delivery set, so it has no
  // secrets to compose.
  const mapped = targets.filter((entry) => entry.target);

  if (mapped.length === 0) {
    console.log(`      ${chalk.dim('⊘ no target-mapped dirs')}`);
    return { status: 'success', output: { secrets: { skipped: 'no target-mapped dirs' } } };
  }

  const logger = {
    log: (line) => console.log(`        ${line}`),
    warn: (line) => console.log(`        ${chalk.yellow(line)}`),
    error: (line) => console.log(`        ${chalk.red(line)}`),
  };

  const results = {};
  const failures = [];

  for (const entry of mapped) {
    console.log(`      ${chalk.cyan(entry.dir)}:`);

    try {
      results[entry.name] = publishTargetSecrets({
        targetDir: entry.path,
        target: entry.target,
        logger,
        dryRun: options.dryRun,
        env: options.env,
        ...(context.execFn ? { execFn: context.execFn } : {}),
      });
      const { failed = [] } = results[entry.name];
      if (failed.length > 0) throw new Error(failedKeys(failed));
    } catch (error) {
      console.log(`      ${chalk.red('✗')} ${entry.dir}${chalk.dim(`: ${error.message}`)}`);
      failures.push(`${entry.dir}: ${error.message}`);
    }
  }

  return {
    status: failures.length > 0 ? 'error' : 'success',
    ...(failures.length > 0 ? { error: failures.join(' ') } : {}),
    output: { secrets: results },
  };
};
