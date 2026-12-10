/**
 * `omega test` at a brand root: each target in turn runs its own `npm run test`
 * with the scope and every unconsumed flag after `--`, then the brand's own
 * `test/e2e/` lane runs here on devkit's runner, on a bare run only. Universal
 * scopes and paths reach every target, a framework id only its owner; unknown
 * prefixes warn and drop. `--target=` narrows the targets and refuses an id whose
 * owner it excludes; `--lane` reaches only the targets declaring it. A web target
 * takes only a path and `--filter`, refusing every scope word (a miss here) and
 * `--layer`, `--reporter`, `--isolation`, `--root`, `--log`; the root itself refuses the
 * gone `--offline` and `--seed-campaigns`. Any failing target, or a path no target ran, exits 1.
 * Contract: docs/shared/testing.md § Brand root.
 */
const fs = require('node:fs');
const path = require('node:path');
const chalk = require('chalk').default;
const attachLogFile = require('@omega.js/devkit/attach-log-file');

const Logger = require('@omega.js/devkit/logger');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { createRunner } = require('@omega.js/devkit/test/runner');
const { GONE_SWITCHES, goneFlagRefusal } = require('@omega.js/devkit/test/gone-flags');
const { declaredLanes } = require('@omega.js/devkit/test/declared-lanes');
const { TARGET_TYPE_ROWS } = require('@omega.js/config');
const { UNIVERSAL_FRAMEWORK_ALIASES, PROJECT_ALIASES, FULL_ALIASES, FANOUT_ENV, NO_MATCH_EXIT_CODE, noMatchMessage, parseTestScope, isPathTargeted, UNMATCHED_ENV, unmatchedIn } = require('@omega.js/devkit/test/scope');
const { resolveBrandRoot, discoverTargets } = require('../lib/brand.js');
const { resolveTargetRun, resolveFrameworkPackage } = require('../lib/framework-bin.js');
const { PICKER_FLAG, assertPickerFlags, assertKnownTargets, parseTargetTokens, targetMatches, buildForwardedFlags } = require('../lib/target-selection.js');
const { runCommand } = require('../lib/run-command.js');

// Prefixes forwarded to every target as-is (each target's own C5 parser interprets them)
const UNIVERSAL_PREFIXES = new Set([
  ...UNIVERSAL_FRAMEWORK_ALIASES,
  ...PROJECT_ALIASES,
  ...FULL_ALIASES,
]);

// id prefix → owning framework package ('desktop' → '@omega.js/desktop', …),
// one per target-type row that has a framework
const ID_TO_FRAMEWORK = Object.fromEntries(
  TARGET_TYPE_ROWS.filter((row) => row.framework).map((row) => [row.id, row.framework])
);

// What the brand-root `omega test` takes: the tail of the refusal it prints.
const ROOT_USAGE = 'a brand-root run takes scope words and paths, [scope|paths] [--target=<name>] [--lane=<name>] [--filter=<text>]';

// The brand's own e2e lane: every suite file in this folder, on devkit's runner.
const BRAND_E2E_DIR = path.join('test', 'e2e');

// The fan-out's own verdict is a log line, not a report row: the report says
// what each target did, this says what the RUN means (#814).
const logger = new Logger('test');

/**
 * Split raw targets into per-target routing: `shared` goes to every target,
 * `perFramework[pkg]` only to the target owning that framework, `invalid`
 * is warned and dropped.
 */
function partitionTargets(rawTargets) {
  const shared = [];
  const perFramework = {};
  const invalid = [];

  for (const raw of rawTargets) {
    const target = String(raw).trim();
    if (!target) continue;

    // Same prefix grammar as scope.js (lowercase-only keeps C:/ paths bare)
    const match = target.match(/^([a-z-]+):/);

    if (!match) {
      shared.push(target);
    } else if (UNIVERSAL_PREFIXES.has(match[1])) {
      shared.push(target);
    } else if (ID_TO_FRAMEWORK[match[1]]) {
      const pkg = ID_TO_FRAMEWORK[match[1]];
      (perFramework[pkg] = perFramework[pkg] || []).push(target);
    } else {
      invalid.push(target);
    }
  }

  return { shared, perFramework, invalid };
}

/**
 * The brand root's targets read through the SAME grammar a target's own runner
 * reads them with, so "did this run name a path?" means one thing everywhere
 * ([#814](https://github.com/Omega-JS-Stack/omega/issues/814)). Every framework
 * id is handed in as an alias, since at this layer they all name a source.
 *
 * @param {string[]} rawTargets - The positional targets, as typed
 * @returns {object} A parseTestScope() result
 */
function namedScope(rawTargets) {
  return parseTestScope(rawTargets, { frameworkAliases: Object.keys(ID_TO_FRAMEWORK) });
}

/**
 * The `--target=` picker: which discovered targets a run may reach.
 * Tokens match a target's NAME through the shared matcher every brand-root
 * picker uses (lib/target-selection.js, which also names the flag: ONE
 * `--target=` on every verb, #780).
 *
 * @param {Array} targets - the discovered target entries
 * @param {string} [picker] - the raw --target value (comma list)
 * @returns {{ tokens: string[], selected: Array }}
 * @throws {Error} when a token matches no target
 */
function pickTargets(targets, picker) {
  const tokens = parseTargetTokens(picker);
  if (tokens.length === 0) {
    return { tokens, selected: targets };
  }

  assertKnownTargets(
    tokens.filter((token) => !targets.some((entry) => targetMatches(entry, token))),
    targets.map((entry) => entry.name),
  );
  const selected = targets.filter((entry) => tokens.some((token) => targetMatches(entry, token)));

  return { tokens, selected };
}

/**
 * The forwarded paths no target ran: each one every target run it reached
 * named in its unmatched file, and each one no target run reached. A run that
 * ended in an error answers nothing.
 *
 * @param {string[]} tokens - The forwarded positionals, as typed
 * @param {Array<{asked?: string[], unmatched?: string[]}>} runs - The runs, each with the tokens it was handed and those it did not carry
 * @returns {string[]} Those paths, in the order typed
 */
function pathsRunNowhere(tokens, runs) {
  return tokens
    .filter((token) => isPathTargeted(namedScope([token])))
    .filter((token) => runs
      .filter((run) => run.asked && run.asked.includes(token))
      .every((run) => run.unmatched && run.unmatched.includes(token)));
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
 * Run the brand's e2e suites in this process; the walk's tee already holds
 * `logs/test.log`, so the runner attaches no log of its own.
 *
 * @param {string} brandRoot - The brand root
 * @returns {Promise<{success: boolean, error?: string}>} runCommand's result shape
 */
async function runBrandLane(brandRoot) {
  const runner = createRunner({
    framework: 'node',
    title: BRAND_E2E_DIR,
    projectRoot: brandRoot,
    roots: [{ source: 'project', dir: path.join(brandRoot, BRAND_E2E_DIR) }],
  });
  // A runner throw is this row's failure, never the walk's: the summary still prints.
  let results;
  try {
    results = await runner.run({ targets: [], reporter: 'pretty' });
  } catch (error) {
    console.error(error.stack);
    return { success: false, error: error.message };
  }
  return results.failed > 0 ? { success: false, error: `${results.failed} failing` } : { success: true };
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
 * Refuse a gone value-less flag by name, before any target hears it.
 *
 * @param {object} options - The verb's parsed argv
 * @throws {Error} a refusal naming the flag
 */
function assertNoGoneSwitch(options) {
  const refused = goneFlagRefusal(options, GONE_SWITCHES, ROOT_USAGE);
  if (refused === null) return;

  const error = new Error(refused);
  error.refusal = true;
  throw error;
}

module.exports = async (options) => {
  assertPickerFlags(options);
  assertNoGoneSwitch(options);

  const brandRoot = resolveBrandRoot(process.cwd());
  if (!brandRoot) {
    console.error(chalk.red(`✗ Not inside a brand monorepo (no config/omega.json5 up the tree): run it at a brand root, with --${PICKER_FLAG}=<name> to pick targets.`));
    return 1;
  }

  // Tee the whole fan-out to <brandRoot>/logs/test.log: which target
  // ran which scope, and the aggregate verdict (each target's own suite output
  // stays in targets/<target>/logs/test.log).
  attachLogFile(path.join(brandRoot, 'logs', 'test.log'));

  // Positional targets: tolerate both `omega-manager test x` (command token
  // present) and flag-alias entry (`--test x`, no token).
  const rawTargets = (options._ || []).map(String);
  if (rawTargets[0] === 'test') rawTargets.shift();

  const { shared, perFramework, invalid } = partitionTargets(rawTargets);
  for (const bad of invalid) {
    console.log(chalk.yellow(`  ⚠ Unknown test scope prefix ignored: ${bad}`));
  }

  // Nothing valid → every target runs bare (its project tests), scope.js parity.
  const runAllBare = shared.length === 0 && Object.keys(perFramework).length === 0;
  const lane = options.lane ? String(options.lane) : null;
  const filter = options.filter ? String(options.filter) : null;
  const layer = options.layer ? String(options.layer) : null;
  const flags = buildForwardedFlags(options);

  const discovered = discoverTargets(brandRoot).filter((entry) => entry.target || entry.custom);
  if (discovered.length === 0) {
    console.log(chalk.yellow('⚠ No target-mapped dirs under targets/: nothing to test.'));
    return;
  }

  const picked = pickTargets(discovered, options[PICKER_FLAG]);

  console.log(chalk.bold(`\nOMEGA brand tests: ${path.basename(brandRoot)}`));

  // ─── Plan: which targets run, with which forwarded ids ────────────────────
  const runs = [];
  // The targets that stepped aside, so the summary reports them even when nothing ran
  const skipped = [];

  // Resolved ONCE per target: the plan below and the --target/id contradiction
  // check both need to know which framework owns which target.
  const resolvedRuns = discovered.map((entry) => ({ entry, run: resolveTargetRun(entry, 'test') }));

  // A per-framework id names its target; a picker that excludes that target
  // contradicts it. Refuse by name rather than run the empty intersection:
  // silently testing nothing is the outcome a green exit must never mean.
  for (const [pkg, ids] of Object.entries(perFramework)) {
    const owner = resolvedRuns.find((item) => item.run.framework === pkg);
    if (!owner || picked.selected.includes(owner.entry)) continue;

    const error = new Error(
      `omega test: refusing --${PICKER_FLAG}=${picked.tokens.join(',')} beside the "${ids[0]}" scope: `
      + `${owner.entry.dir} owns that framework and --${PICKER_FLAG} excludes it. Nothing ran.\n`
      + 'Name the same target on both, or drop one of them.',
    );
    error.refusal = true;
    throw error;
  }

  for (const { entry, run } of resolvedRuns) {
    if (!picked.selected.includes(entry)) continue;

    if (run.kind === 'error') {
      // Only an error if this target was (or would be) addressed
      if (runAllBare || shared.length > 0) {
        runs.push({ entry, error: run.detail, asked: shared });
      }
      continue;
    }

    // A brand-owned script (a custom target's, a custom-mode backend's) never
    // hears the scope vocabulary: it is the frameworks', and a lane is scope too,
    // so only a bare, unlaned run addresses one. A missing script is the brand's
    // only on a custom target.
    const brandOwned = run.kind === 'skip' ? !run.framework : !run.frameworkScript;
    if (brandOwned && (!runAllBare || lane)) continue;

    // An opt-in lane reaches only the frameworks that serve it; the rest say
    // so in one line and the run stays green (#775).
    if (!brandOwned && lane && !declaresLane(entry, run.framework, lane)) {
      console.log(chalk.dim(`  ⊘ ${entry.name}: no "${lane}" lane in ${run.framework}: skipped`));
      skipped.push({ name: entry.name, detail: `no "${lane}" lane` });
      continue;
    }

    const args = brandOwned ? [] : [...shared, ...(perFramework[run.framework] || [])];
    if (!runAllBare && args.length === 0) continue; // targeted run, not addressed to this target

    // An addressed target with no `test` script has nothing to run and nothing broken
    if (run.kind === 'skip') {
      console.log(chalk.dim(`  ⊘ ${entry.name}: ${run.detail}: skipped`));
      skipped.push({ name: entry.name, detail: run.detail });
      continue;
    }

    // The flags and the scope ride the same `forwarded` seam every other
    // brand-root fan-out uses (commands/deploy.js, lib/verb-fanout.js), so they
    // land after the script's `--`. Re-resolved only when there IS something to
    // forward: a bare run keeps its first resolution.
    const handed = [...flags, ...args];
    const flagged = handed.length ? resolveTargetRun(entry, 'test', handed) : run;

    runs.push({
      entry,
      framework: flagged.framework || 'custom',
      command: flagged.command,
      args: flagged.args,
      label: flagged.label,
      asked: args,
    });
  }

  // ─── The brand's own e2e lane, after the targets ───────────────────────────
  // A bare run only: the lane hears no scope vocabulary and no flags, so a
  // scoped, picked, laned, filtered or layered run is asking for something else.
  if (runAllBare && !lane && !filter && !layer && picked.tokens.length === 0 && fs.existsSync(path.join(brandRoot, BRAND_E2E_DIR))) {
    runs.push({
      entry: { name: BRAND_E2E_DIR, path: brandRoot },
      framework: 'brand',
      inProcess: true,
      label: 'its suites, in this process',
    });
  }

  // Every positional the walk forwards to some target, as typed.
  const forwarded = [...shared, ...Object.values(perFramework).flat()];

  if (runs.length === 0) {
    console.log(chalk.yellow('⚠ No target matches the requested scope: nothing ran.'));
    printSummary([], skipped);

    // A named path no target could even be asked for is the typo the
    // target-level rule catches. A bare prefix (`desktop:` with no path) names
    // no file, so it keeps the warning above and an exit 0.
    const unrun = pathsRunNowhere(forwarded, runs);
    unrun.forEach((token) => logger.error(noMatchMessage(token)));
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
      const result = run.inProcess
        ? await runBrandLane(brandRoot)
        : await runCommand(run.command, run.args, run.entry.path, { [FANOUT_ENV]: '1', [UNMATCHED_ENV]: unmatchedFile });

      // The distinct no-match code: this target ran nothing it was asked, a no-op
      // here and not a failure. Only its file says which paths it lacks, so a miss
      // on the filter or a scope word names no path.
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
  const unrun = pathsRunNowhere(forwarded, runs);
  const misses = summary.filter((entry) => entry.missed);
  if (unrun.length > 0) {
    unrun.forEach((token) => logger.error(noMatchMessage(token)));
    failed = true;
  } else if (!failed && misses.length > 0 && misses.length === summary.length) {
    logger.error(filter === null ? noMatchMessage(rawTargets.join(' ')) : `No case matches "${filter}" in any target.`);
    failed = true;
  }

  if (failed) {
    return 1;
  }
};
