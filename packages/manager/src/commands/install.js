/**
 * `omega install` (`omega i`) at a brand root: flip the whole brand tree's
 * `@omega.js/*` specs in ONE call, never once per target.
 *
 *   omega i local        → file:-link every @omega.js dep from the local monorepo (one tree install)
 *   omega i live         → restore every file: spec to its exact registry version (the default)
 *   omega i <kind> --dry-run → print the plan, write and install nothing
 *
 * Both halves are devkit's (`linkLocalPackages`, `restoreRegistrySpecs`), which
 * walk every target from the brand root themselves. Either flip then heals the
 * brand's Claude settings and its push checks; neither touches the user's own.
 */
const chalk = require('chalk').default;

const { dryRunLine } = require('@omega.js/devkit/dry-run');
const Logger = require('@omega.js/devkit/logger');
const local = require('@omega.js/devkit/local');
const { resolveBrandRoot } = require('../lib/brand.js');
const { ensureClaudeSettings, invalidWarning, SETTINGS_FILE, LOCAL_SETTINGS_FILE, PLUGIN_ID } = require('../lib/claude-settings.js');
const { ensurePushChecks, pushChecksLines } = require('../lib/push-checks.js');

const LOCAL_KINDS = ['local', 'l', 'dev', 'd', 'development'];
const LIVE_KINDS = ['live', 'prod', 'p', 'production'];

const logger = new Logger('install');

/**
 * Heal the brand's Claude settings: the omega plugin on, whichever copy the
 * machine's `omega` marketplace holds.
 * @param {string} brandRoot - The brand root
 */
function healPlugin(brandRoot) {
  const { committed, local: privateFile } = ensureClaudeSettings(brandRoot);
  for (const [file, verdict] of [[SETTINGS_FILE, committed], [LOCAL_SETTINGS_FILE, privateFile]]) {
    if (verdict === 'invalid') {
      logger.warn(invalidWarning(file));
    }
  }
  if (committed !== 'invalid') {
    logger.log(`Claude plugin: ${PLUGIN_ID} loads in this brand, from this machine's omega marketplace.`);
  }
}

/**
 * Keep the brand's push checks right: a link brings the hook and the settings line, and registry
 * versions take them away.
 * @param {string} brandRoot - The brand root
 * @param {{ env?: object }} options - The environment git runs in
 */
function healPushChecks(brandRoot, { env }) {
  const { changes, left } = pushChecksLines(brandRoot, ensurePushChecks(brandRoot, { env }), { env });
  changes.forEach((line) => logger.log(`${line}.`));
  left.forEach((line) => logger.warn(line));
}

module.exports = async (options = {}) => {
  const { env } = options;
  const brandRoot = resolveBrandRoot(process.cwd());
  if (!brandRoot) {
    console.error(chalk.red('✗ Not inside a brand monorepo (no config/omega.json5 up the tree): run `omega i local` or `omega i live` at the brand root.'));
    return 1;
  }

  // `omega i local` puts the kind after the verb; a flag spelling (`--install local`) carries it as the flag's value
  const kind = (options._ || [])[1] ?? [options.install, options.i].find((value) => typeof value === 'string') ?? 'live';
  const dryRun = !!options.dryRun;
  const plan = dryRun ? ' (dry run: nothing is written or installed)' : '';

  if (LOCAL_KINDS.includes(kind)) {
    const monorepoRoot = local.resolveMonorepoRoot({ env });
    logger.log(`Linking every @omega.js package in ${brandRoot} from ${monorepoRoot}${plan}...`);
    const actions = await local.linkLocalPackages({ dir: brandRoot, monorepoRoot, logger, dryRun, env });
    const linked = actions.filter((action) => action.action === 'link').length;
    const done = dryRun ? dryRunLine(`link ${linked} package(s)`) : `Linked ${linked} package(s).`;
    logger.log(linked > 0 ? done : 'Already linked: nothing to do.');
    if (!dryRun) {
      healPlugin(brandRoot);
      healPushChecks(brandRoot, { env });
    }
    return;
  }

  if (LIVE_KINDS.includes(kind)) {
    logger.log(`Restoring registry specs across ${brandRoot}${plan}...`);
    const actions = await local.restoreRegistrySpecs({ dir: brandRoot, logger, dryRun, env });
    const flipped = actions.filter((action) => action.action === 'flip').length;
    const done = dryRun ? dryRunLine(`restore ${flipped} spec(s) to registry versions`) : `Restored ${flipped} spec(s) to registry versions.`;
    logger.log(flipped > 0 ? done : 'Already on registry specs: nothing to flip.');
    if (!dryRun) {
      healPlugin(brandRoot);
      healPushChecks(brandRoot, { env });
    }
    return;
  }

  console.error(chalk.red(`✗ Unknown install kind "${kind}": \`omega i\` takes local (${LOCAL_KINDS.join(', ')}) or live (${LIVE_KINDS.join(', ')}).`));
  return 1;
};

module.exports.LOCAL_KINDS = LOCAL_KINDS;
module.exports.LIVE_KINDS = LIVE_KINDS;
