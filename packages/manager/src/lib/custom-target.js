/**
 * Custom targets: what a target the framework does not own IS, its names and
 * the scripts it declares. Everything it can DO is one of those scripts: no
 * script, no verb, and nothing is inferred. The run itself has one home for
 * every target type, `framework-bin.js`'s `resolveTargetRun`.
 *
 * The contract, and how it inherits the brand's env keys:
 * docs/manager/index.md § Custom targets.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { isCustomTargetEntry } = require('@omega.js/config');
const { isPlainObject } = require('@omega.js/config/merge');

/**
 * The custom target NAMES a brand config declares.
 *
 * @param {object} brandConfig - The merged brand config.
 * @returns {string[]} Target names, in config order.
 */
function customTargetNames(brandConfig) {
  const targets = brandConfig?.targets;
  if (!isPlainObject(targets)) {
    return [];
  }

  return Object.keys(targets).filter((name) => isCustomTargetEntry(targets[name]));
}

/**
 * A target dir's package.json scripts — the whole verb surface of a custom
 * target. An unreadable or absent package.json declares nothing.
 *
 * @param {string} targetPath - Absolute path to the target dir.
 * @returns {Object<string, string>} Script name → command.
 */
function targetScripts(targetPath) {
  const pkg = jetpack.read(path.join(targetPath, 'package.json'), 'json');
  return isPlainObject(pkg?.scripts) ? pkg.scripts : {};
}

module.exports = {
  customTargetNames,
  targetScripts,
};
