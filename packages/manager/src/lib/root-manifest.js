/**
 * The brand root's package.json, as a workspace operation reads it: the parsed
 * manifest, or the result the operation steps aside with.
 */
const { join } = require('node:path');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;

/**
 * Read the root manifest, printing why when there is none to work on.
 * @param {string} brandRoot - Absolute brand root.
 * @param {string} key - The operation's own key in the run summary's output.
 * @returns {{ pkg: object } | { stepAside: object }} `stepAside` is the operation's return value.
 */
function readRootManifest(brandRoot, key) {
  const raw = jetpack.read(join(brandRoot, 'package.json'));
  if (!raw) {
    console.log(`      ${chalk.dim('⊘ no root package.json yet (the structure operation scaffolds it)')}`);
    return { stepAside: { output: { [key]: 'missing' } } };
  }

  try {
    return { pkg: JSON.parse(raw) };
  } catch (e) {
    console.log(`      ${chalk.yellow('⚠')} Root package.json doesn't parse (${e.message}): fix it by hand`);
    return { stepAside: { status: 'warned', reason: "root package.json doesn't parse", output: { [key]: 'unparseable' } } };
  }
}

module.exports = { readRootManifest };
