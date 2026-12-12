/**
 * `omega test [--target=<names>] [--scope=brand|framework|all] [--filter=<text>] [paths]`
 * at a brand root: on a bare run only, the brand's own `test/e2e/` suites run first on the
 * kit's runner, one at a time. Then each picked target (every target when `--target` is left
 * off) runs its own `npm run test` in turn. A framework's own script takes the scope, the paths
 * and every flag the root does not own after `--`; a brand-owned script (a custom target's, a
 * custom-mode backend's) is the brand scope, taking the paths and the filter. A custom-mode
 * backend's framework scope is its framework's own verb; a custom target has none and steps aside.
 * `--lane` reaches only the targets declaring it. Any failing target, or a path no target
 * ran, exits 1. Contract: docs/shared/testing.md § Brand root.
 */
const path = require('node:path');
const chalk = require('chalk').default;
const attachLogFile = require('@omega.js/devkit/attach-log-file');

const Logger = require('@omega.js/devkit/logger');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { runScopes, suitePaths } = require('@omega.js/devkit/test/run-kit');
const { declaredLanes } = require('@omega.js/devkit/test/declared-lanes');
const { FANOUT_ENV, NO_MATCH_EXIT_CODE, noMatchMessage, readTestArgs, UNMATCHED_ENV, unmatchedIn } = require('@omega.js/devkit/test/scope');
const { resolveBrandRoot, discoverTargets } = require('../lib/brand.js');
const { resolveTargetRun, resolveTargetCommand, resolveFrameworkPackage } = require('../lib/framework-bin.js');
const { PICKER_FLAG, assertPickerFlags, selectTargets, buildForwardedFlags } = require('../lib/target-selection.js');
const { runCommand } = require('../lib/run-command.js');

// The brand's own e2e suites: every suite file in this folder, on the kit's runner.
const BRAND_E2E_DIR = path.join('test', 'e2e');

// Each brand e2e suite boots a whole stack, so they run one at a time.
const POOL = 1;

// The fan-out's own verdict is a log line, not a report row: the report says
// what each target did, this says what the RUN means.
const logger = new Logger('test');

/**
 * The forwarded paths no target ran: each one every target run it reached
 * named in its unmatched file, and each one no target run reached. A run that
 * ended in an error answers nothing.
 *
 * @param {string[]} paths - The forwarded paths, as typed
 * @param {Array<{asked?: string[], unmatched?: string[]}>} runs - The runs, each with the paths it was handed and those it did not carry
 * @returns {string[]} Those paths, in the order typed
 */
function pathsRunNowhere(paths, runs) {
  return paths.filter((one) => runs
    .filter((run) => run.asked && run.asked.includes(one))
    .every((run) => run.unmatched && run.unmatched.includes(one)));
}

/**
 * Does this target's framework declare `lane`? The framework's package.json
 * `omega.testLanes` is the SSOT: a lane is the framework's to own, and the
 * brand root only needs to know which targets it applies to.
 *
 * @param {object} entry - the discovered target entry
 * @param {string} framework - the framework package name
 * @param {string} lane - the --lane value
 * @returns {boolean}
 */
function declaresLane(entry, framework, lane) {
  const resolved = resolveFrameworkPackage(entry.path, framework);
  return resolved !== null && declaredLanes(resolved.pkg).includes(lane);
}

/**
 * Run the brand's e2e suites on the kit's runner, one file at a time, since each
 * boots a whole stack. The runner's output passes through this process, so the
 * walk's `logs/test.log` tee holds it.
 *
 * @param {string} brandRoot - The brand root
 * @returns {Promise<{success: boolean, error?: string}>} runCommand's result shape
 */
async function runBrandLane(brandRoot) {
  const code = await runScopes({
    scope: 'brand',
    targetRoot: brandRoot,
    frameworkRoot: brandRoot,
    paths: [BRAND_E2E_DIR],
    pool: POOL,
    log: (line) => logger.log(line),
    error: (line) => logger.error(line),
  });
  return code === 0 ? { success: true } : { success: false, error: `exit ${code}` };
}

/**
 * The run's summary: every target that ran, then every one that stepped aside.
 * It prints on every run, so a run that skipped everything still reports.
 *
 * @param {Array} summary - `{ name, ok, missed, detail }` per target that ran.
 * @param {Array} skipped - `{ name, detail }` per target that stepped aside.
 */
function printSummary(summary, skipped) {
  console.log(chalk.bold('\nTest summary'));
  for (const entry of summary) {
    if (entry.missed) {
      console.log(`  ${chalk.dim('⊘')} ${entry.name} ${chalk.dim(`(${entry.detail})`)}`);
      continue;
    }
    console.log(entry.ok
      ? `  ${chalk.green('✓')} ${entry.name}`
      : `  ${chalk.red('✗')} ${entry.name} ${chalk.dim(`(${entry.detail})`)}`);
  }
  for (const entry of skipped) {
    console.log(`  ${chalk.dim('⊘')} ${entry.name} ${chalk.dim(`(skipped: ${entry.detail})`)}`);
  }
}

/**
 * What the run asks, by the one reader every `omega test` uses; a refusal throws.
 *
 * @param {object} options - The verb's parsed argv
 * @returns {object} readTestArgs' answer
 * @throws {Error} a refusal naming the word or flag
 */
function readArgs(options) {
  // `--test x`, the flag-alias entry, carries no verb token, and the reader's `_[0]` is the verb.
  const positionals = options._ || [];
  // The root declares no lane of its own: it hands each one to the targets whose framework declares it.
  const args = readTestArgs(positionals[0] === 'test' ? options : { ...options, _: ['test', ...positionals] }, 'root', null);
  if (args.refused === null) return args;

  const error = new Error(args.refused);
  error.refusal = true;
  throw error;
}

module.exports = async (options) => {
  assertPickerFlags(options);
  const { targets: tokens, scope, paths, filter } = readArgs(options);

  const brandRoot = resolveBrandRoot(process.cwd());
  if (!brandRoot) {
    console.error(chalk.red(`✗ Not inside a brand monorepo (no config/omega.json5 up the tree): run it at a brand root, with --${PICKER_FLAG}=<name> to pick targets.`));
    return 1;
  }

  // Tee the whole fan-out to <brandRoot>/logs/test.log: which target
  // ran which scope, and the aggregate verdict (each target's own suite output
  // stays in targets/<target>/logs/test.log).
  attachLogFile(path.join(brandRoot, 'logs', 'test.log'));

  const lane = options.lane ? String(options.lane) : null;
  const flags = buildForwardedFlags(options);

  const discovered = discoverTargets(brandRoot).filter((entry) => entry.target || entry.custom);
  if (discovered.length === 0) {
    console.log(chalk.yellow('⚠ No target-mapped dirs under targets/: nothing to test.'));
    return;
  }

  const picked = selectTargets({ targets: discovered, target: options.target }).selected;

  console.log(chalk.bold(`\nOMEGA brand tests: ${path.basename(brandRoot)}`));

  // ─── Plan: which targets run, with what handed on ─────────────────────────
  const runs = [];
  // The targets that stepped aside, so the summary reports them even when nothing ran
  const skipped = [];
  const stepAside = (entry, detail) => {
    console.log(chalk.dim(`  ⊘ ${entry.name}: ${detail}: skipped`));
    skipped.push({ name: entry.name, detail });
  };

  // One planned run of a target, or the error its resolve answered.
  const plan = (entry, resolved) => runs.push(resolved.kind === 'error'
    ? { entry, error: resolved.detail, asked: paths }
    : { entry, framework: resolved.framework || 'custom', command: resolved.command, args: resolved.args, label: resolved.label, asked: paths });

  // ─── The brand's own e2e lane, before the targets ──────────────────────────
  // A bare run only: the lane hears no flags and no paths, so a picked, framework-scoped,
  // laned, filtered or path run is asking for something else. A folder holding no suite runs nothing.
  if (paths.length === 0 && !lane && filter === null && tokens === null && scope !== 'framework' && suitePaths(brandRoot, [BRAND_E2E_DIR]).length > 0) {
    runs.push({
      entry: { name: BRAND_E2E_DIR, path: brandRoot },
      framework: 'brand',
      brandLane: true,
      label: 'its suites, on the kit\'s runner',
    });
  }

  for (const entry of picked) {
    const run = resolveTargetRun(entry, 'test');

    if (run.kind === 'error') {
      plan(entry, run);
      continue;
    }

    // A brand-owned script (a custom target's, a custom-mode backend's) is the
    // brand scope, handed the paths and the filter; it hears no lane. A missing
    // script is the brand's only on a custom target.
    const brandOwned = run.kind === 'skip' ? !run.framework : !run.frameworkScript;
    if (brandOwned && lane) continue;
    if (brandOwned) {
      if (scope !== 'framework') {
        if (run.kind === 'skip') stepAside(entry, run.detail);
        else plan(entry, resolveTargetRun(entry, 'test', [...paths, ...(filter === null ? [] : [`--filter=${filter}`])], { toBrandScript: true }));
      }
      // Its framework scope is its framework's own verb; a custom target has none, so its `all` is its brand.
      if (scope !== 'brand' && run.framework) {
        plan(entry, resolveTargetCommand(entry, 'test', ['test', ...buildForwardedFlags({ ...options, scope: 'framework' }), ...paths]));
      } else if (scope === 'framework') {
        stepAside(entry, 'no framework suites');
      }
      continue;
    }

    // An opt-in lane reaches only the frameworks that serve it; the rest say
    // so in one line and the run stays green.
    if (lane && !declaresLane(entry, run.framework, lane)) {
      stepAside(entry, `no "${lane}" lane`);
      continue;
    }

    // An addressed target with no `test` script has nothing to run and nothing broken
    if (run.kind === 'skip') {
      stepAside(entry, run.detail);
      continue;
    }

    // A framework's own script takes the flags and the paths through the one
    // forwarding seam every brand-root fan-out uses.
    plan(entry, resolveTargetRun(entry, 'test', [...flags, ...paths]));
  }

  if (runs.length === 0) {
    console.log(chalk.yellow('⚠ No target matches the requested scope: nothing ran.'));
    printSummary([], skipped);

    // A named path no target could even be asked for is the typo the target-level rule catches.
    const unrun = pathsRunNowhere(paths, runs);
    unrun.forEach((one) => logger.error(noMatchMessage(one)));
    if (unrun.length > 0) return 1;
    return;
  }

  // ─── Execute sequentially, streaming each target's output ─────────────────
  const summary = [];
  let failed = false;
  // Each target run's unmatched file, one per run.
  const scratch = makeTempDir('omega-test-walk-');

  try {
    for (const [index, run] of runs.entries()) {
      const label = `[${index + 1}/${runs.length}] ${run.entry.name}`;

      if (run.error) {
        console.log(chalk.red(`\n✗ ${label}: ${run.error}`));
        summary.push({ name: run.entry.name, ok: false, detail: run.error });
        failed = true;
        continue;
      }

      console.log(chalk.cyan(`${`\n─── ${label} ${chalk.dim(`(${run.framework})`)}: ${run.label}`.trimEnd()} ───`));
      const unmatchedFile = scratch.path(String(index));
      // This target is being ASKED, not chosen: the signal lets its CLI answer a
      // path it does not carry with a code of its own, and name it in the file.
      const result = run.brandLane
        ? await runBrandLane(brandRoot)
        : await runCommand(run.command, run.args, run.entry.path, { [FANOUT_ENV]: '1', [UNMATCHED_ENV]: unmatchedFile });

      // The distinct no-match code: this target ran nothing it was asked, a no-op
      // here and not a failure. Only its file says which paths it lacks, so a miss
      // on the filter names no path.
      const missed = !result.success && result.code === NO_MATCH_EXIT_CODE;
      run.unmatched = unmatchedIn(unmatchedFile);

      const missDetail = run.unmatched.length === 0 && filter !== null ? `no case matches "${filter}"` : 'no test file matches';
      summary.push({ name: run.entry.name, ok: result.success, missed, detail: missed ? missDetail : result.error });
      if (!result.success && !missed) failed = true;
    }
  } finally {
    scratch.remove();
  }

  // ─── Summary + aggregate exit ──────────────────────────────────────────────
  printSummary(summary, skipped);

  // A forwarded path no target ran is a typo, though another path ran: each is
  // named. With none, every target missing still means the run tested nothing,
  // and a green exit must never mean that: a filter's miss is named as one.
  const unrun = pathsRunNowhere(paths, runs);
  const misses = summary.filter((entry) => entry.missed);
  if (unrun.length > 0) {
    unrun.forEach((one) => logger.error(noMatchMessage(one)));
    failed = true;
  } else if (!failed && misses.length > 0 && misses.length === summary.length) {
    logger.error(filter === null ? noMatchMessage(paths.join(' ')) : `No case matches "${filter}" in any target.`);
    failed = true;
  }

  if (failed) {
    return 1;
  }
};
