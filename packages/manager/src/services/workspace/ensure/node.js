/**
 * Ensure the brand root names the one Node version everything in it runs on:
 * the config's `node.toolchain`, in the root `.nvmrc` and the root
 * `package.json` (`devEngines.runtime`, which npm enforces). A target holds
 * neither, so nothing here touches one.
 */
const chalk = require('chalk').default;

const { ensureNodePins } = require('@omega.js/devkit/node-pins');
const { readRootManifest } = require('../../../lib/root-manifest.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');

module.exports = async ({ brandRoot, options = {} }) => {
  const { env = process.env, dryRun = false } = options;

  const { stepAside } = readRootManifest(brandRoot, 'node');
  if (stepAside) return stepAside;

  const changed = ensureNodePins(brandRoot, { env, dryRun });
  if (!changed.length) {
    console.log(`      ${chalk.green('✓')} Root .nvmrc + package.json name the configured Node`);
    return null;
  }

  const files = changed.join(' + ');
  if (dryRun) {
    return dryRunPlan(`set the configured Node in the root ${files}`, { output: { node: 'planned' } });
  }

  console.log(`      ${chalk.green('✓')} Set the configured Node in the root ${files}`);
  return { output: { node: { changed } } };
};
