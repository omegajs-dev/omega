/**
 * `omega update` at a brand root: every target through its own framework's
 * `omega update`. A failing target never blocks the rest; any failure exits 1.
 *
 * An unpicked run ends on the BRAND ROOT's `@omega.js/manager` pin: without it
 * the lockstep gate would refuse a manager-behind brand for good. That leg runs
 * devkit's update in-process (a bin spawned here would dispatch straight back)
 * and names that one package, so the brand's own root tooling is never touched.
 *
 * Flags and the release-age rule: docs/shared/updates.md.
 */
const path = require('node:path');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const attachLogFile = require('@omega.js/devkit/attach-log-file');

const { findTarget } = require('@omega.js/devkit/omega-bin');
// The module object, not the function: the root leg is the one caller that
// runs devkit's update in-process, and its test replaces this export.
const devkitUpdate = require('@omega.js/devkit/update');
const { resolveBrandRoot, discoverTargets } = require('../lib/brand.js');
const { resolveFrameworkBin } = require('../lib/framework-bin.js');
const { runCommand } = require('../lib/run-command.js');
const { PICKER_FLAG, assertPickerFlags, selectTargets, buildForwardedFlags } = require('../lib/target-selection.js');
const { registerPath, dueEntries, formatDueSteps } = require('../lib/breaking-changes.js');

// The one @omega.js dependency a brand-root shell manifest carries
const ROOT_PACKAGE = '@omega.js/manager';

module.exports = async (options = {}) => {
  assertPickerFlags(options);

  const { env } = options;
  const brandRoot = resolveBrandRoot(process.cwd());
  if (!brandRoot) {
    console.error(chalk.red(`✗ Not inside a brand monorepo (no config/omega.json5 up the tree): run it at a brand root, with --${PICKER_FLAG}=<name> to pick targets.`));
    return 1;
  }

  // Tee the whole fan-out to <brandRoot>/logs/update.log (#623) — which target
  // was checked, what it reported, what installed.
  attachLogFile(path.join(brandRoot, 'logs', 'update.log'), { env });

  const targets = discoverTargets(brandRoot).filter((entry) => entry.target);
  const { selected } = selectTargets({ targets, target: options[PICKER_FLAG] });

  if (selected.length === 0) {
    console.error(chalk.red('✗ This brand has no targets under targets/ — nothing checked.'));
    return 1;
  }

  const forwarded = buildForwardedFlags(options);

  console.log(chalk.bold(`\nOMEGA brand update: ${path.basename(brandRoot)} ${chalk.dim(`(${selected.map((entry) => entry.name).join(', ')})`)}`));

  // ─── Fan out, streaming each target's report — targets are independent ─────
  const summary = [];

  for (const [index, entry] of selected.entries()) {
    const label = `[${index + 1}/${selected.length}] ${entry.name}`;
    const target = findTarget(entry.path);

    if (!target || target.kind !== 'framework') {
      console.log(chalk.red(`\n✗ ${label}: no framework dependency detected (target-root package.json)`));
      summary.push({ name: entry.name, ok: false, detail: 'no framework dependency detected' });
      continue;
    }

    const binPath = resolveFrameworkBin(target.dir, target.name);
    if (!binPath) {
      console.log(chalk.red(`\n✗ ${label}: ${target.name} is not installed (node_modules climb from ${target.dir} found no bin)`));
      summary.push({ name: entry.name, ok: false, detail: `${target.name} is not installed` });
      continue;
    }

    console.log(chalk.cyan(`${`\n─── ${label} ${chalk.dim(`(${target.name})`)} — omega update ${forwarded.join(' ')}`.trimEnd()} ───`));
    const result = await runCommand(process.execPath, [binPath, 'update', ...forwarded], entry.path, undefined, { env });
    if (result.stopped) return result.code;
    summary.push({ name: entry.name, ok: result.success, detail: result.error });
  }

  // ─── The brand root: its @omega.js/manager pin, and nothing else ───────────
  const rootManifest = jetpack.read(path.join(brandRoot, 'package.json'), 'json') || {};
  const rootSpec = rootManifest.dependencies?.[ROOT_PACKAGE] || rootManifest.devDependencies?.[ROOT_PACKAGE];

  let rootResult = null;
  if (!options[PICKER_FLAG] && rootSpec) {
    console.log(chalk.cyan(`${`\n─── [root] brand root ${chalk.dim(`(${ROOT_PACKAGE})`)} — omega update ${forwarded.join(' ')}`.trimEnd()} ───`));
    try {
      rootResult = await devkitUpdate.runUpdate({
        dir: brandRoot,
        only: [ROOT_PACKAGE],
        dryRun: options.dryRun || options['dry-run'],
        major: options.major,
        minAge: options.minAge ?? options['min-age'],
        forceFresh: options.forceFresh || options['force-fresh'],
        env,
      });
      summary.push({ name: 'brand root', ok: true });
    } catch (error) {
      if (error.stopped) throw error;
      console.log(chalk.red(`✗ brand root: ${error.message}`));
      summary.push({ name: 'brand root', ok: false, detail: error.message });
    }
  }

  // ─── Summary + aggregate exit ──────────────────────────────────────────────
  console.log(chalk.bold('\nUpdate summary'));
  for (const entry of summary) {
    console.log(entry.ok
      ? `  ${chalk.green('✓')} ${entry.name}`
      : `  ${chalk.red('✗')} ${entry.name} ${chalk.dim(`— ${entry.detail}`)}`);
  }

  const steps = byHandSteps(brandRoot, rootResult);
  if (steps.length > 0) console.log(`\n${steps.join('\n')}`);

  if (summary.some((entry) => !entry.ok)) {
    return 1;
  }
};

/**
 * The by-hand block for a root leg that installed a new manager pin: the
 * register entries due since the old pin's publish day, read from the copy
 * the install just put on disk. A dry run or an unmoved pin prints nothing.
 * @param {string} brandRoot
 * @param {{ report: object, selection: object|null }|null} result - The root leg's runUpdate result.
 * @returns {string[]}
 */
function byHandSteps(brandRoot, result) {
  const moved = result?.selection?.updates.find((update) => update.name === ROOT_PACKAGE);
  if (!moved) return [];

  const row = result.report.rows.find((entry) => entry.name === ROOT_PACKAGE);
  const publishedAt = row.time?.[moved.from];
  const file = registerPath(brandRoot);
  const entries = publishedAt ? dueEntries(jetpack.read(file), publishedAt) : null;
  return formatDueSteps({ from: moved.from, entries, file });
}
