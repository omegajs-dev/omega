/**
 * `omega bump` at a brand root: move the brand's ONE version.
 *
 *   omega bump                      → print the brand's version and stop
 *   omega bump patch|minor|major    → write the next one, root AND every target
 *   omega bump <kind> --dry-run     → name each file it would write, and write none
 *
 * The root package.json `version` is the master, and `omega deploy` refuses a
 * target that drifted from it: both read `@omega.js/devkit/brand-version`.
 * It never commits and never tags: the ship flow owns the `chore(release)`
 * commit that carries the bump and the CHANGELOG move together.
 */
const chalk = require('chalk').default;

const Logger = require('@omega.js/devkit/logger');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const { readBrandVersion, bumpBrandVersion, KINDS } = require('@omega.js/devkit/brand-version');
const { resolveBrandRoot, loadBrand } = require('../lib/brand.js');

const logger = new Logger('bump');

module.exports = async (options = {}) => {
  const brandRoot = resolveBrandRoot(process.cwd());
  if (!brandRoot) {
    console.error(chalk.red('✗ Not inside a brand monorepo (no config/omega.json5 up the tree): run `omega bump` at the brand root.'));
    return 1;
  }

  const kind = (options._ || [])[1];
  if (kind !== undefined && !KINDS.includes(kind)) {
    console.error(chalk.red(`✗ Unknown bump "${kind}": \`omega bump\` takes ${KINDS.join(', ')}.`));
    return 1;
  }

  // A report and a dry run write nothing, the machine's brand list included
  const brand = loadBrand(brandRoot, { env: options.env, record: Boolean(kind) && !options.dryRun });

  // A bare run REPORTS: the brand's number, and nothing written. Reading it
  // through the same module the bump writes with means the print can never
  // name a version the bump would disagree with.
  if (!kind) {
    console.log(`${brand.id} v${readBrandVersion({ dir: brandRoot }).version}`);
    return;
  }

  console.log(chalk.bold(`\nOMEGA brand bump ${chalk.dim(`(${brand.id}, ${kind})`)}`));

  const { previous, next, files } = bumpBrandVersion({ brandRoot, kind, dryRun: !!options.dryRun, logger });

  if (options.dryRun) {
    console.log(`  ${chalk.dim(dryRunLine(`move ${brand.id} ${previous} -> ${next}`))}`);
    return;
  }

  console.log(`  ${chalk.green('✓')} ${brand.id} ${chalk.cyan(`${previous} -> ${next}`)} ${chalk.dim(`(${files.length} file${files.length === 1 ? '' : 's'})`)}`);
  console.log(chalk.dim('  Nothing committed and nothing tagged: the ship flow owns the chore(release) commit.'));
};
