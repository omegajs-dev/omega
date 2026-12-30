/**
 * `omega migrate` at a brand root: the ONE verb that converts a legacy brand.
 * A bare run reports and writes nothing; `--execute` converts, unless
 * `--dry-run` stands beside it; `--target=` narrows the target walk. A report
 * exits 1 while anything is due or refused; `--execute` exits 1 on a refusal, on
 * a key the strict schema still refuses, or on a config the loader refuses.
 *
 * The rule set, src/migrate/, is the only code that knows an old name. The
 * passes and their order: docs/manager/index.md.
 */
const fs = require('node:fs');
const path = require('node:path');
const chalk = require('chalk').default;

const { loadConfig, resolveConfigPath, TARGETS } = require('@omega.js/config');
const { layerFiles, authoredConfigFiles, migrateConfigFile } = require('../migrate/config-pass.js');
const { envFiles, migrateEnv } = require('../migrate/env-pass.js');
const { resolveBrandRoot, discoverTargets, loadBrand } = require('../lib/brand.js');
const { PICKER_FLAG, assertPickerFlags, selectTargets } = require('../lib/target-selection.js');
const { walkMigrations, printBlock } = require('../lib/migrate-walk.js');
const { registerPath } = require('../lib/breaking-changes.js');

module.exports = async (options = {}) => {
  assertPickerFlags(options);

  const brandRoot = resolveBrandRoot(process.cwd());
  if (!brandRoot) {
    console.error(chalk.red('✗ Not inside a brand monorepo (no config/omega.json5 up the tree): run `omega migrate` at the brand root.'));
    return 1;
  }

  // The picker refuses an unknown name BEFORE anything is written
  const targets = discoverTargets(brandRoot, { env: options.env }).filter((entry) => entry.target || entry.custom);
  const { selected } = selectTargets({ targets, target: options[PICKER_FLAG] });

  // A dry run vetoes the conversion, as it does on the migrations service
  const execute = options.execute === true && !options.dryRun;
  const report = options.dryRun ? '(report only: --dry-run)' : '(report only: --execute converts)';
  console.log(chalk.bold(`\nOMEGA migrate: ${brandRoot} ${chalk.dim(execute ? '(converting)' : report)}`));

  const baseFile = resolveConfigPath(brandRoot);
  const authoredFiles = authoredConfigFiles(baseFile, targets);
  const configBlocks = authoredFiles.map((authored) => ({ heading: path.relative(brandRoot, authored.file), ...migrateConfigFile(authored, execute) }));
  const envBlocks = envFiles(brandRoot, targets).map((envPath) => ({ heading: path.relative(brandRoot, envPath), ...migrateEnv(envPath, execute) }));

  // The config pass runs first, so a leg's merge meets the root's current key
  // names; a root file a leg then wrote is judged as it now stands.
  const rootFiles = layerFiles(path.dirname(baseFile));
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  const rootBefore = rootFiles.map(read);
  const targetBlocks = walkMigrations(selected, { execute, brandRoot });
  rootFiles.forEach((file, index) => {
    if (read(file) !== rootBefore[index]) rejudge(configBlocks, path.relative(brandRoot, file), authoredFiles.find((authored) => authored.file === file) || { file }, execute);
  });
  const loadBlocks = [loadBlock(brandRoot, targets, { env: options.env, record: execute })];

  for (const block of configBlocks) printBlock(block, 'no retired keys: this config is current');
  for (const block of envBlocks) printBlock(block, 'no retired env keys');
  for (const block of targetBlocks) printBlock(block, 'nothing to migrate');
  for (const block of loadBlocks) printBlock(block, 'the brand config loads');
  const blocks = [...configBlocks, ...envBlocks, ...targetBlocks, ...loadBlocks];

  const count = (key) => blocks.reduce((sum, block) => sum + (Array.isArray(block[key]) ? block[key].length : block[key] || 0), 0);
  const [due, changed, errors] = [count('due'), count('changed'), count('errors')];
  console.log(`\n${due} due, ${changed} changed, ${errors} ${errors === 1 ? 'error' : 'errors'}`);
  console.log(`By-hand steps for every shape OMEGA changed after a conversion: ${registerPath(brandRoot)}`);

  // A key the strict schema refuses still fails the brand's load, so it fails the run in both modes
  if (errors > 0 || (!execute && due > 0) || count('undeclared') > 0) return 1;
};

/**
 * Load the brand config as a build would, once every file is in its final
 * state: the brand root through the manage walk's loadBrand, then each
 * framework target. Every error the loader throws or returns is one line,
 * and a message a second load repeats (the brand file read again) prints once.
 * @param {string} brandRoot
 * @param {Array<object>} targets - discoverTargets entries.
 * @param {object} options - `env`, the environment each load reads, and
 *   `record`, false on a report so no load writes the machine registry line.
 * @returns {{ heading: string, due: string[], changed: string[], errors: string[] }}
 */
function loadBlock(brandRoot, targets, { env, record }) {
  const seen = new Set();
  const errors = [];
  const add = (where, message) => {
    if (seen.has(message)) return;
    seen.add(message);
    errors.push(`${where}: ${message}`);
  };

  const brand = loadBrand(brandRoot, { env, record });
  if (brand.configError) add('brand', brand.configError);
  for (const message of brand.configErrors) add('brand', message);

  for (const entry of targets.filter((target) => TARGETS.includes(target.target))) {
    try {
      for (const message of loadConfig(entry.path, entry.target, { env, record }).errors) add(entry.name, message);
    } catch (error) {
      add(entry.name, error.message);
    }
  }

  return { heading: 'config load', due: [], changed: [], errors };
}

/**
 * Judge a brand root omega file again after a leg merged into it: what the
 * first pass changed stands, and the second pass's findings replace the first's.
 * A file the leg created gets its first block, after the root's others.
 * @param {object[]} blocks - The config-pass blocks, updated in place.
 * @param {string} heading - The file, relative to the brand root.
 * @param {object} authored - The file's authoredConfigFiles entry, or `{ file }` for one the leg created.
 * @param {boolean} execute
 */
function rejudge(blocks, heading, authored, execute) {
  const again = migrateConfigFile(authored, execute);
  const block = blocks.find((entry) => entry.heading === heading);
  if (block) {
    Object.assign(block, { changed: [...block.changed, ...again.changed], due: again.due, errors: again.errors, undeclared: again.undeclared });
    return;
  }
  const after = blocks.findLastIndex((entry) => !entry.heading.startsWith('targets'));
  blocks.splice(after + 1, 0, { heading, ...again });
}
