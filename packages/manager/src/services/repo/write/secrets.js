/**
 * Every target's composed `.env` set, published as the SOURCE repo's Actions
 * secrets, so a brand can be brought current without deploying anything. The
 * publisher is devkit's, the one every deploy precheck calls.
 *
 * A key this brand's config requires that the cascade cannot value, or a signing
 * key whose path names no file, is an error and nothing is sent for that target:
 * half a signing set on a runner is a green build nobody can install. A key `gh`
 * refuses fails the target's change, the rest of its keys sent. Either way the
 * next target is still tried. With no repo to hold them, none is sent.
 */
const chalk = require('chalk').default;
const { failedKeys } = require('@omega.js/devkit/actions-secrets');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const { publishTargetSecrets } = require('@omega.js/devkit/target-secrets');
const { change } = require('../../../lib/change.js');

const say = (line) => console.log(`        ${line}`);

module.exports = async function ensureSecrets(context) {
  const { targets = [], options = {}, serviceData = {} } = context;

  // Null: the `repo` step asked GitHub for it and was refused
  if (serviceData.repo === null) {
    console.log(`      ${chalk.dim('⊘ No secrets sent: the repo that would hold them could not be made')}`);
    return;
  }

  // The same mapping every target-shaped operation uses: a dir the brand maps
  // to a framework. A CUSTOM target has no schema delivery set, so it has no
  // secrets to compose.
  const mapped = targets.filter((entry) => entry.target);

  if (mapped.length === 0) {
    console.log(`      ${chalk.dim('⊘ no target-mapped dirs')}`);
    return { output: { secrets: { skipped: 'no target-mapped dirs' } } };
  }

  const results = {};
  const failures = [];

  for (const entry of mapped) {
    console.log(`      ${chalk.cyan(entry.dir)}:`);

    const spec = {
      targetDir: entry.path,
      target: entry.target,
      env: options.env,
      ...(context.execFn ? { execFn: context.execFn } : {}),
    };

    // What it would send, or why it sends nothing. Its lines are the real call's too, so
    // they are printed only when none follows, less the plan line `change` says itself
    const lines = [];
    const keep = (line) => lines.push(line);
    let plan;
    try {
      plan = publishTargetSecrets({ ...spec, logger: { log: keep, warn: keep, error: keep }, dryRun: true });
    } catch (error) {
      console.log(`      ${chalk.red('✗')} ${entry.dir}${chalk.dim(`: ${error.message}`)}`);
      failures.push(`${entry.dir}: ${error.message}`);
      continue;
    }

    if (plan.skipped || options.dryRun) {
      lines.filter((line) => !line.startsWith(dryRunLine(''))).forEach(say);
    }
    if (plan.skipped) {
      results[entry.name] = plan;
      continue;
    }
    if (options.dryRun) say(chalk.dim(`Keys: ${plan.planned.join(', ')}`));

    const made = await change(context, {
      what: `publish ${plan.planned.length} secret(s) of ${entry.dir}`,
      write: () => {
        const sent = publishTargetSecrets({
          ...spec,
          logger: { log: say, warn: (line) => say(chalk.yellow(line)), error: (line) => say(chalk.red(line)) },
        });
        if (sent.failed.length > 0) throw new Error(failedKeys(sent.failed));
        return sent;
      },
    });
    if (made) results[entry.name] = made.answer;
  }

  return {
    ...(failures.length > 0 ? { status: 'error', error: failures.join(' ') } : {}),
    output: { secrets: results },
  };
};
