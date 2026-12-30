/**
 * Every target's composed `.env` set, published as the SOURCE repo's Actions
 * secrets, so a brand can be brought current without deploying anything. The
 * publisher is devkit's, the one every deploy precheck calls.
 *
 * A target that still owes a key sends nothing, since half a signing set on a runner is a
 * green build nobody can install: a warning names each key, and its own deploy refuses it.
 * Any other refusal, such as a signing path out of its level, is an error. A key `gh` refuses
 * fails the target's change, the rest of its keys sent. Either way the next target is still
 * tried. Then what GitHub holds and no target is sent goes, by devkit's one answer too.
 */
const chalk = require('chalk').default;
const { deleteActionsSecrets, failedKeys } = require('@omega.js/devkit/actions-secrets');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const { deletedLine, findStaleSecrets, nothingDeletedLine, staleDeed } = require('@omega.js/devkit/stale-secrets');
const { publishTargetSecrets } = require('@omega.js/devkit/target-secrets');
const { change } = require('../../../lib/change.js');

const say = (line) => console.log(`        ${line}`);

/**
 * Delete each secret of the source repo that omega sends for no target, as ONE change. A send
 * GitHub refused leaves everything standing: the old key may be what the deploys still work by.
 *
 * @param {object} context - The step's own
 * @returns {Promise<string|undefined>} The warning it printed, for the summary of the run
 */
async function deleteStale(context) {
  const { brandRoot, execFn, options = {} } = context;
  if (context.changes.some(({ status }) => status === 'failed')) return undefined;

  const { repo, stale, kept, reason } = findStaleSecrets({ dir: brandRoot, env: options.env, execFn });
  if (kept) console.log(`      ${chalk.yellow('⚠')} ${kept}`);
  if (reason) console.log(`      ${chalk.dim(`⊘ ${nothingDeletedLine(reason)}`)}`);
  if (stale.length === 0) return kept;

  await change(context, {
    what: staleDeed({ repo, stale }),
    write: () => {
      const { deleted, failed } = deleteActionsSecrets({ repo, keys: stale, execFn, env: options.env });
      if (failed.length === 0) return;

      // The change names every key, so a refusal says which of them went all the same
      throw new Error([failedKeys(failed), ...(deleted.length > 0 ? [deletedLine({ repo, stale: deleted })] : [])].join('; '));
    },
  });

  return kept;
}

module.exports = async function ensureSecrets(context) {
  const { githubApi: github, sourceRepoInfo: source, targets = [], options = {} } = context;

  // The repo service makes it, unless GitHub refused. A dry run answers for a real one
  if (!options.dryRun && !github.getRepo(source.owner, source.name)) {
    console.log(`      ${chalk.dim(`⊘ No secrets sent: ${source.slug}, which would hold them, is not on GitHub`)}`);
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
  const owing = [];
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
      // The keys the target still owes, on that refusal alone
      const owed = (error.missing || []).map(({ key }) => key);
      console.log(`      ${owed.length > 0 ? chalk.yellow('⚠') : chalk.red('✗')} ${entry.dir}${chalk.dim(`: ${error.message}`)}`);
      if (owed.length > 0) {
        owing.push(`${entry.dir} owes ${owed.join(', ')}, and its deploy is refused until then`);
      } else {
        failures.push(`${entry.dir}: ${error.message}`);
      }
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

  const kept = await deleteStale(context);
  const warnings = kept ? [...owing, kept] : owing;

  return {
    ...(warnings.length > 0 ? { status: 'warned', reason: warnings.join('; ') } : {}),
    ...(failures.length > 0 ? { status: 'error', error: [...failures, ...warnings].join(' ') } : {}),
    output: { secrets: results },
  };
};
