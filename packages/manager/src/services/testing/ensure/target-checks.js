/**
 * Health checks grouped by target, then the repo-level ones once, since Actions
 * belong to a repo and not to a target. What each target gets:
 * docs/manager/testing.md.
 *
 * Local checks always run. A live one (homepage, API health, npm latest, GitHub
 * Actions) prints a "would" line in a dry run, so a dry run never touches the
 * network. Any failed check makes the service an error, any warning warned. The
 * output shape is the one RunSummary's drill-down reads.
 */
const chalk = require('chalk').default;

const {
  createRecorder,
  defaultExec,
  checkTargetFiles,
  checkFrameworkVersion,
  checkWorkingTree,
  checkHomepage,
  checkBrandAssets,
  checkApiHealth,
  checkVisitorAddresses,
  checkGitHubActions,
} = require('../lib/checks.js');

module.exports = async (context) => {
  const { brandId, brandRoot, companyRoot, brandConfig, targets, options } = context;

  // Tests hand in `fetch` (the live addresses, answered on this machine) and
  // `exec` (npm and gh reach the network) through runManage's options
  const ctx = {
    brandId,
    brandRoot,
    companyRoot,
    env: options?.env,
    brandConfig,
    dryRun: options?.dryRun || false,
    fetchImpl: options?.fetch || globalThis.fetch,
    exec: options?.exec || ((command, execOptions) => defaultExec(command, { env: options?.env, ...execOptions })),
    versionCache: {},
  };

  const recorder = createRecorder();

  for (const entry of targets.filter((item) => item.target)) {
    console.log(`      ${chalk.cyan('┌')} ${chalk.cyan.bold(entry.name)} ${chalk.dim(`→ ${entry.target}`)}`);

    checkTargetFiles(recorder, entry);
    checkFrameworkVersion(recorder, entry, ctx);

    if (entry.target === 'web') {
      const live = await checkHomepage(recorder, entry, ctx);
      if (live || ctx.dryRun) {
        await checkBrandAssets(recorder, entry, ctx);
      }
    }

    if (entry.target === 'backend') {
      const live = await checkApiHealth(recorder, entry, ctx);
      if (live || ctx.dryRun) {
        await checkVisitorAddresses(recorder, entry, ctx);
      }
    }

    console.log(`      ${chalk.cyan('└')}`);
  }

  console.log(`      ${chalk.cyan('┌')} ${chalk.cyan.bold('repo')}`);
  checkWorkingTree(recorder, ctx);
  checkGitHubActions(recorder, ctx);
  console.log(`      ${chalk.cyan('└')}`);

  const { passed, warned, failed } = recorder.results();
  const status = failed.length > 0 ? 'error' : warned.length > 0 ? 'warned' : 'success';

  return {
    status,
    ...(failed.length > 0 ? { error: failed.map((f) => f.name).join(', ') } : {}),
    // The reason carries each warned check's own text, not just its name —
    // the summary line is all a run prints for a warned service, so
    // `outdated (1.0.0 → 1.2.0)` has to survive the rollup.
    ...(status === 'warned'
      ? { reason: warned.map((w) => (w.warning ? `${w.name}: ${w.warning}` : w.name)).join('; ') }
      : {}),
    output: {
      results: { passed, warned, failed },
      counts: recorder.counts(),
    },
  };
};
