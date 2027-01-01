/**
 * The brand-root VERB fan-out: `omega build` and `omega clean`, one walk over
 * every target, framework and custom alike.
 *
 * Unlike deploy, targets are INDEPENDENT: a failure never stops the walk, and
 * any failure exits 1. A target with no such script steps aside LOUDLY and is
 * never counted a failure.
 *
 * --dry-run is CONSUMED here, never forwarded: no framework's build or clean
 * honors it, so a forwarded flag would really run. Every target prints the
 * command it would have run instead.
 */
const path = require('node:path');
const chalk = require('chalk').default;
const attachLogFile = require('@omega.js/devkit/attach-log-file');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const { upperFirst } = require('@omega.js/client/modules/text-case.js');

const { resolveBrandRoot, discoverTargets } = require('./brand.js');
const { resolveTargetRun } = require('./framework-bin.js');
const { runCommand } = require('./run-command.js');
const { targetEnv } = require('./target-env.js');
const { PICKER_FLAG, assertPickerFlags, selectTargets, buildForwardedFlags } = require('./target-selection.js');

// Both spellings of the flag this fan-out consumes (see the header)
const DRY_RUN_KEYS = ['dry-run', 'dryRun'];

// What the walk prints and readFanout() reads back
const DRY_RUN_MARK = ' (dry run)';
const SUMMARY = 'summary';
const PASSED = '✓';
const FAILED = '✗';

/**
 * Run one verb across the brand's targets.
 *
 * @param {string} verb - The verb ('build' | 'clean').
 * @param {object} [options] - The parsed CLI options (--target= consumed, the rest forwarded), and `env`,
 *   the environment the targets run in (default: process.env).
 * @param {object} [deps] - Test seam: { run } replaces runCommand.
 * @returns {Promise<number|undefined>} - 1 on a failure, else nothing; only a retired
 *                                        picker throws, and it throws before any work.
 */
async function runVerbFanout(verb, options = {}, deps = {}) {
  assertPickerFlags(options);

  const { env = process.env } = options;
  const run = deps.run || runCommand;

  const brandRoot = resolveBrandRoot(process.cwd());
  if (!brandRoot) {
    console.error(chalk.red(`✗ Not inside a brand monorepo (no config/omega.json5 up the tree): run it at a brand root, with --${PICKER_FLAG}=<name> to pick targets.`));
    return 1;
  }

  // Tee the whole fan-out to <brandRoot>/logs/<verb>.log: the walk's
  // OWN verdict on disk (a target's output rides its own log: runCommand
  // inherits the terminal, so a child never passes through these writers).
  attachLogFile(path.join(brandRoot, 'logs', `${verb}.log`), { env });

  const targets = discoverTargets(brandRoot, { env }).filter((entry) => entry.target || entry.custom);
  const { selected } = selectTargets({ targets, target: options[PICKER_FLAG] });

  if (selected.length === 0) {
    console.error(chalk.red(`✗ This brand has no targets under targets/: nothing ${verb === 'clean' ? 'cleaned' : 'built'}.`));
    return 1;
  }

  const forwarded = buildForwardedFlags(options, DRY_RUN_KEYS);
  const dryRun = !!options.dryRun;

  console.log(chalk.bold(`\nOMEGA brand ${verb}: ${path.basename(brandRoot)}${dryRun ? chalk.dim(DRY_RUN_MARK) : ''} ${chalk.dim(`(${selected.map((entry) => entry.name).join(' → ')})`)}`));

  return walkTargets({ verb, selected, forwarded, dryRun, run, env });
}

/**
 * Run one verb on each selected target in turn, through `resolveTargetRun`, and
 * print the summary. Targets are independent: a failure never stops the walk.
 * @param {object} input
 * @param {string} input.verb - The verb as the targets receive it.
 * @param {Array} input.selected - The discovered targets, already in order.
 * @param {string[]} input.forwarded - The args every target's script receives after `--`.
 * @param {boolean} [input.dryRun] - Stop at each lane's plan where the verb's row says so.
 * @param {Function} [input.run] - The runner (runCommand unless a test seams it), handed `targetEnv`'s answer over `input.env` (default: process.env).
 * @param {Function} [input.resolve] - entry to its run, which is handed `input.env` as it is; a fan-out verb's `resolveTargetRun` unless given.
 * @returns {Promise<number|undefined>} 1 when any target failed, a stop's own code once one ended a target, else nothing
 */
async function walkTargets({ verb, selected, forwarded, dryRun = false, run = runCommand, resolve, env = process.env }) {
  const summary = [];
  const resolveEntry = resolve || ((entry) => resolveTargetRun(entry, verb, forwarded, { dryRun }));

  for (const [index, entry] of selected.entries()) {
    const label = `[${index + 1}/${selected.length}] ${entry.name}`;
    const resolved = resolveEntry(entry);

    // A target that declares no such script has nothing to do and nothing
    // broken — the skip NAMES the target and the verb, because a verb that
    // quietly did nothing is indistinguishable from one that worked
    if (resolved.kind === 'skip') {
      console.log(chalk.dim(`\n⊘ ${label}: ${resolved.detail}, skipped`));
      continue;
    }

    // Under --dry-run the run IS the plan line — nothing executes on either
    // lane, and a target that would have been skipped still says so above
    if (resolved.kind === 'plan') {
      console.log(chalk.dim(`\n⊘ ${label}: ${dryRunLine(resolved.what)}`));
      continue;
    }

    if (resolved.kind === 'error') {
      console.log(chalk.red(`\n✗ ${label}: ${resolved.detail}`));
      summary.push({ name: entry.name, ok: false, detail: resolved.detail });
      continue;
    }

    console.log(chalk.cyan(`${`\n─── ${label} ${chalk.dim(`(${resolved.framework || 'custom'})`)}: ${resolved.label}`.trimEnd()} ───`));
    // A `resolve` of the caller's runs the framework's CLI by path, which folds for itself
    const result = await run(resolved.command, resolved.args, entry.path, undefined, { env: resolve ? env : targetEnv(entry, verb, { shell: env }) });
    if (result.stopped) return result.code;

    summary.push({ name: entry.name, ok: result.success, detail: result.error });
  }

  console.log(chalk.bold(`\n${upperFirst(verb)} ${SUMMARY}`));
  for (const entry of summary) {
    console.log(entry.ok
      ? `  ${chalk.green(PASSED)} ${entry.name}`
      : `  ${chalk.red(FAILED)} ${entry.name} ${chalk.dim(`(${entry.detail})`)}`);
  }

  if (summary.some((entry) => !entry.ok)) {
    return 1;
  }
}

/**
 * How a fan-out ended, read from its log at the brand root.
 * @param {string} logText - The whole log, as the tee wrote it.
 * @returns {{ dryRun: boolean, targets: Object<string, boolean>|null }} By target name, true for one
 *   that passed. A target the walk skipped has no name there; null when the walk never got to its summary.
 */
function readFanout(logText) {
  const lines = logText.split('\n');
  const dryRun = lines.some((line) => line.startsWith('OMEGA brand ') && line.includes(`${DRY_RUN_MARK} (`));

  const at = lines.findLastIndex((line) => new RegExp(`^\\S+ ${SUMMARY}$`).test(line));
  if (at === -1) return { dryRun, targets: null };

  const rows = lines.slice(at + 1).map((line) => new RegExp(`^ {2}(${PASSED}|${FAILED}) (\\S+)`).exec(line)).filter(Boolean);
  return { dryRun, targets: Object.fromEntries(rows.map(([, mark, name]) => [name, mark === PASSED])) };
}

module.exports = { runVerbFanout, walkTargets, readFanout };
