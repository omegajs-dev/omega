/**
 * `omega test [--target=<names>] [--scope=brand|framework|all] [--filter=<text>] [--pool=<n>] [paths]`
 * at a brand root: the brand's own `test/e2e/` suites first (a bare run's, or those a path picks),
 * on the kit's runner one at a time, then each target's `npm run test` in turn: every picked one
 * (all with no `--target`), or with paths only those a path reaches, each path spelled from the
 * target's folder. A framework's own script takes the scope, the paths and every flag the root does
 * not own after `--`; a brand-owned script (a custom target's, a custom-mode backend's) is the brand
 * scope, taking its paths and the filter. A custom-mode backend's framework scope is its framework's
 * own verb; a custom target has none. `--lane` reaches only the targets declaring it. A path nothing
 * runs ends the run on 1 before any target starts. Contract: docs/shared/testing.md § Brand root.
 */
const fs = require('node:fs');
const path = require('node:path');
const chalk = require('chalk').default;
const attachLogFile = require('@omega.js/devkit/attach-log-file');

const Logger = require('@omega.js/devkit/logger');
const { resolveTyped, respell, isInside } = require('@omega.js/devkit/typed-path');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { STOP_SIGNALS, signalExitCode } = require('@omega.js/devkit/stop-signals');
const {
  runScopes, scopePaths, pathsInto, hintPath, suitePaths, NO_MATCH_ENV, SUMMARY_ENV,
} = require('@omega.js/devkit/test/run-kit');
const { declaredLanes } = require('@omega.js/devkit/test/declared-lanes');
const { FANOUT_ENV, NO_MATCH_EXIT_CODE, noMatchMessage, readTestArgs } = require('@omega.js/devkit/test/scope');
const { resolveBrandRoot, discoverTargets } = require('../lib/brand.js');
const { resolveTargetRun, resolveTargetCommand, resolveFrameworkPackage } = require('../lib/framework-bin.js');
const { PICKER_FLAG, assertPickerFlags, selectTargets, buildForwardedFlags } = require('../lib/target-selection.js');
const { runCommand } = require('../lib/run-command.js');
const { targetEnv } = require('../lib/target-env.js');

// The brand's own e2e suites: every suite file in this folder, on the kit's runner.
const BRAND_E2E_DIR = path.join('test', 'e2e');

// Each brand e2e suite boots a whole stack, so they run one at a time.
const POOL = 1;

// The codes of a run a stop signal ended: the walk ends on one, whatever was left to run.
const STOP_CODES = STOP_SIGNALS.map(signalExitCode);

// The fan-out's own verdict is a log line, not a report row: the report says
// what each target did, this says what the RUN means.
const logger = new Logger('test');

/**
 * What the typed paths pick of the brand's own e2e suites.
 *
 * @param {string} brandRoot - The brand root
 * @param {string[]} paths - The paths as typed
 * @returns {string[][]} For each, its suite paths from the brand root; the whole folder when the path holds it
 */
function lanePaths(brandRoot, paths) {
  return scopePaths(brandRoot, paths).map((picked) => picked.flatMap((each) => {
    if (isInside(BRAND_E2E_DIR, each)) return [each];
    return isInside(each, BRAND_E2E_DIR) ? [BRAND_E2E_DIR] : [];
  }));
}

/**
 * One typed path as a brand-owned script is handed it, from the target's own
 * folder. Its runner decides what a test file is, so any path there reaches it;
 * a glob hands over the files it matches, since only `omega test` reads one.
 *
 * @param {string} dir - The target's folder
 * @param {string} typed - The path as typed
 * @returns {string[]} Nothing when it reaches no file there
 */
function scriptPaths(dir, typed) {
  const at = resolveTyped(typed);
  if (!fs.existsSync(at)) return scopePaths(dir, [typed])[0];
  if (isInside(at, dir)) return ['.'];
  return isInside(dir, at) ? [respell(typed, process.cwd(), dir)] : [];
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
 * @param {string[]} paths - The suite paths to run, from the brand root
 * @param {string|null} filter - The case filter
 * @param {object} options - `env`, the whole environment the suites run in
 * @returns {Promise<{success: boolean, code?: number, error?: string}>} runCommand's result shape
 */
async function runBrandLane(brandRoot, paths, filter, { env }) {
  const code = await runScopes({
    scope: 'brand',
    targetRoot: brandRoot,
    frameworkRoot: brandRoot,
    paths: paths.map((each) => path.join(brandRoot, each)),
    filter,
    env: { ...env, [FANOUT_ENV]: '1' },
    pool: POOL,
    log: (line) => logger.log(line),
    error: (line) => logger.error(line),
  });
  return code === 0 ? { success: true } : { success: false, code, error: `exit code ${code}` };
}

/**
 * Run a brand-owned script, handed the files the kit's root run hands a package. One
 * exit code answers for every run the script chains, so a failure any of them counted
 * fails it whatever that code; a filter's no-match line is a miss when none counted a case.
 *
 * @param {object} run - The planned run
 * @param {string|null} filter - The case filter
 * @param {object} options - `env`, the environment the script runs in
 * @returns {Promise<{success: boolean, code?: number, error?: string, missed: boolean}>} runCommand's result, and whether the filter matched no case there
 */
async function runBrandScript(run, filter, { env }) {
  const scratch = makeTempDir('omega-brand-script-');
  try {
    const files = { [SUMMARY_ENV]: scratch.path('summary'), ...(filter === null ? {} : { [NO_MATCH_ENV]: scratch.path('no-match') }) };
    const result = await runCommand(run.command, run.args, run.entry.path, { [FANOUT_ENV]: '1', ...files }, { env: targetEnv(run.entry, 'test', { shell: env }) });
    const written = (name) => (fs.existsSync(files[name]) ? fs.readFileSync(files[name], 'utf8') : '');
    // A root run that handed this process files of its own still hears what the script wrote.
    for (const name of Object.keys(files)) {
      if (env[name] && written(name) !== '') fs.appendFileSync(env[name], written(name));
    }
    const counts = written(SUMMARY_ENV).split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const matched = counts.some(({ passed, failed }) => passed + failed > 0);
    const failures = counts.reduce((sum, { failed }) => sum + failed, 0);
    return {
      ...result,
      ...(result.success && failures > 0 ? { success: false, error: `exit code 0, ${failures} failed` } : {}),
      missed: filter !== null && written(NO_MATCH_ENV) !== '' && !matched,
    };
  } finally {
    scratch.remove();
  }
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
  // The root declares no lane of its own: it hands each one to the targets whose framework declares it.
  const args = readTestArgs(options, 'root', null);
  if (args.refused === null) return args;

  const error = new Error(args.refused);
  error.refusal = true;
  throw error;
}

// `env` comes off first: the reader below refuses every name it does not know as a typed flag
module.exports = async ({ env = process.env, ...options }) => {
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
  attachLogFile(path.join(brandRoot, 'logs', 'test.log'), { env });

  const lane = options.lane ? String(options.lane) : null;
  const flags = buildForwardedFlags(options);

  const discovered = discoverTargets(brandRoot, { env }).filter((entry) => entry.target || entry.custom);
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
  // `asked` is the typed paths the target would have taken
  const stepAside = (entry, detail, asked) => {
    console.log(chalk.dim(`  ⊘ ${entry.name}: ${detail}: skipped`));
    skipped.push({ name: entry.name, detail, asked });
  };

  // One planned run of a target, or the error its resolve answered, with the typed paths it takes.
  const plan = (entry, resolved, asked) => runs.push(resolved.kind === 'error'
    ? { entry, error: resolved.detail, asked }
    : {
      entry,
      framework: resolved.framework || 'custom',
      brandScript: resolved.frameworkScript === false,
      command: resolved.command,
      args: resolved.args,
      label: resolved.label,
      asked,
    });

  // The roots the paths are looked for in: the targets' first, then their frameworks'.
  const ownRoots = [];
  const shippedRoots = [];

  // ─── The brand's own e2e lane, before the targets ──────────────────────────
  // A bare run's, or the suites a path picks: a picked, framework-scoped or laned run, or a filter
  // with no path, is asking for something else. A folder holding no suite runs nothing.
  if (!lane && tokens === null && scope !== 'framework' && suitePaths(brandRoot, [BRAND_E2E_DIR]).length > 0) {
    // The lane's own folder, since no other suite at the brand root runs
    ownRoots.push(path.join(brandRoot, BRAND_E2E_DIR));
    const picks = paths.length === 0 ? [] : lanePaths(brandRoot, paths);
    const suites = paths.length === 0 && filter === null ? [BRAND_E2E_DIR] : picks.flat();
    if (suites.length > 0) {
      runs.push({
        entry: { name: BRAND_E2E_DIR, path: brandRoot },
        framework: 'brand',
        suites,
        label: 'its suites, on the kit\'s runner',
        asked: paths.filter((one, at) => picks[at].length > 0),
      });
    }
  }

  for (const entry of picked) {
    const run = resolveTargetRun(entry, 'test');

    // A brand-owned script (a custom target's, a custom-mode backend's) is the
    // brand scope, handed the paths and the filter; it hears no lane. A missing
    // script is the brand's only on a custom target.
    const brandOwned = run.kind === 'skip' ? !run.framework : !run.frameworkScript;

    // The typed paths this target takes: those into its own folder, and those into its framework's package.
    const shippedRoot = scope !== 'brand' && run.framework ? resolveFrameworkPackage(entry.path, run.framework) : null;
    const intoTarget = () => (brandOwned ? paths.filter((one) => scriptPaths(entry.path, one).length > 0) : pathsInto(entry.path, paths));
    const own = scope === 'framework' ? [] : intoTarget();
    const shipped = shippedRoot === null ? [] : pathsInto(shippedRoot.dir, paths);
    if (scope !== 'framework') ownRoots.push(entry.path);
    if (shippedRoot !== null) shippedRoots.push(shippedRoot.dir);
    if (paths.length > 0 && own.length === 0 && shipped.length === 0) continue;

    const spelled = (asked) => asked.map((one) => respell(one, process.cwd(), entry.path));

    if (run.kind === 'error') {
      plan(entry, run, own);
      continue;
    }

    if (brandOwned && lane) {
      stepAside(entry, run.kind === 'skip' ? run.detail : 'its own "test" script takes no lane', own);
      continue;
    }
    if (brandOwned) {
      if (scope !== 'framework' && (paths.length === 0 || own.length > 0)) {
        if (run.kind === 'skip') stepAside(entry, run.detail, own);
        else plan(entry, resolveTargetRun(entry, 'test', [...own.flatMap((one) => scriptPaths(entry.path, one)), ...(filter === null ? [] : [`--filter=${filter}`])], { toBrandScript: true }), own);
      }
      // Its framework scope is its framework's own verb; a custom target has none, so its `all` is its brand.
      if (scope !== 'brand' && run.framework && (paths.length === 0 || shipped.length > 0)) {
        plan(entry, resolveTargetCommand(entry, 'test', ['test', ...buildForwardedFlags({ ...options, scope: 'framework' }), ...spelled(shipped)]), shipped);
      } else if (scope === 'framework') {
        stepAside(entry, 'no framework suites', own);
      }
      continue;
    }

    const asked = paths.filter((one) => own.includes(one) || shipped.includes(one));

    // An opt-in lane reaches only the frameworks that serve it; the rest say
    // so in one line and the run stays green.
    if (lane && !declaresLane(entry, run.framework, lane)) {
      stepAside(entry, `no "${lane}" lane`, asked);
      continue;
    }

    // An addressed target with no `test` script has nothing to run and nothing broken
    if (run.kind === 'skip') {
      stepAside(entry, run.detail, asked);
      continue;
    }

    // A framework's own script takes the flags and the paths through the one
    // forwarding seam every brand-root fan-out uses.
    plan(entry, resolveTargetRun(entry, 'test', [...flags, ...spelled(asked)]), asked);
  }

  // A path nothing runs ends the run though another path would run, and no target starts: each is
  // named with the target that holds it and stepped aside, else as the typo it is.
  const unrun = paths.filter((one) => !runs.some((run) => run.asked.includes(one)));
  if (unrun.length > 0) {
    unrun.forEach((one) => {
      const aside = skipped.filter((each) => each.asked.includes(one)).map((each) => `${each.name} steps aside, ${each.detail}`);
      logger.error(aside.length > 0 ? `Nothing runs "${one}": ${aside.join('; ')}.` : noMatchMessage(one, hintPath(one, [...ownRoots, ...shippedRoots])));
    });
    return 1;
  }

  if (runs.length === 0) {
    console.log(chalk.yellow('⚠ No target matches the requested scope: nothing ran.'));
    printSummary([], skipped);
    return;
  }

  // ─── Execute sequentially, streaming each target's output ─────────────────
  const summary = [];
  let failed = false;

  // What a target that ran nothing it was asked says, and the run when every one did
  let nothing = { target: 'holds no suites', run: 'No target holds a test file.' };
  if (paths.length > 0) nothing = { target: 'no typed path matched', run: 'No typed path matched in any target.' };
  if (filter !== null) nothing = { target: `no case matches "${filter}"`, run: `No case matches "${filter}" in any target.` };

  for (const [index, run] of runs.entries()) {
    const label = `[${index + 1}/${runs.length}] ${run.entry.name}`;

    if (run.error) {
      console.log(chalk.red(`\n✗ ${label}: ${run.error}`));
      summary.push({ name: run.entry.name, ok: false, detail: run.error });
      failed = true;
      continue;
    }

    console.log(chalk.cyan(`${`\n─── ${label} ${chalk.dim(`(${run.framework})`)}: ${run.label}`.trimEnd()} ───`));
    // This target is being ASKED, not chosen: the signal lets its CLI answer a
    // filter that matched none of its cases with a code of its own.
    let result;
    if (run.suites) result = await runBrandLane(brandRoot, run.suites, filter, { env });
    else if (run.brandScript) result = await runBrandScript(run, filter, { env });
    else result = await runCommand(run.command, run.args, run.entry.path, { [FANOUT_ENV]: '1' }, { env });

    if (STOP_CODES.includes(result.code)) return result.code;

    // The distinct no-match code, or the kit's no-match line from a brand-owned script:
    // this target ran nothing it was asked, a no-op here and not a failure.
    const missed = run.brandScript ? result.missed : result.code === NO_MATCH_EXIT_CODE;
    summary.push({ name: run.entry.name, ok: result.success, missed, detail: missed ? nothing.target : result.error });
    if (!result.success && !missed) failed = true;
  }

  // ─── Summary + aggregate exit ──────────────────────────────────────────────
  printSummary(summary, skipped);

  // Every target missing means the run tested nothing, and a green exit must never mean that.
  const misses = summary.filter((entry) => entry.missed);
  if (!failed && misses.length > 0 && misses.length === summary.length) {
    logger.error(nothing.run);
    failed = true;
  }

  if (failed) {
    return 1;
  }
};
