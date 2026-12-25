/**
 * Config writeback: the manager side of @omega.js/config's comment-preserving
 * editor, and the one writer of a config value. An answer or an id a service
 * resolved lands in config/omega.json5, its one home: the brand's own file, or
 * the company's for an answer every brand of it shares (answer-home.js).
 */

const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

const { writeConfigValues, resolveConfigPath, schemaRule, getAtPath, FILE_NAME } = require('@omega.js/config');
const { isPlainObject } = require('@omega.js/config/merge');
const { answerHome, isShared, savedFor } = require('./answer-home.js');
const { dryRunPlan } = require('./run-gates.js');

// The config file, in the brand and in the company's folder alike
const CONFIG_FILE = `config/${FILE_NAME}`;

/**
 * One level's config/omega.json5 as written, never the resolved config: only a file
 * says who answered.
 *
 * @param {string} root - The brand root, or the company's folder
 * @returns {Object|null} Null with no such file
 */
function writtenConfig(root) {
  const file = resolveConfigPath(root);
  return file ? JSON5.parse(jetpack.read(file)) : null;
}

/**
 * Whether a config closes a path: a key above it holds a value that is no object, most often
 * the `false` that turns a section off, so the editor can write nothing under it.
 *
 * @param {Object} config - One level's config as written
 * @param {string} path - A shared answer's path, dotted keys alone
 * @returns {boolean}
 */
function closesPath(config, path) {
  const above = path.split('.').slice(0, -1);

  return above.some((_, index) => {
    const held = getAtPath(config, above.slice(0, index + 1).join('.'));
    return held !== undefined && !isPlainObject(held);
  });
}

/**
 * The home of one config answer: answerHome, with the answers of a shared path that stay in
 * the brand. A `false` turns something off for the brand that said it, a path the brand's own
 * file holds (`null` included) would win over the company's, and a company with no config
 * file, or with that section turned off in it, has nowhere to keep one.
 *
 * @param {Object} context - Handler context ({ brandRoot, companyRoot })
 * @param {string} path - Dot path
 * @param {*} [value] - The answer, left out while it is still asked for
 * @returns {{ root: string, place: string }}
 */
function configHome(context, path, value) {
  const { brandRoot, companyRoot } = context;
  const home = answerHome(context, schemaRule(path), CONFIG_FILE);
  const inBrand = isShared(context, home) && (value === false
    || !resolveConfigPath(companyRoot)
    || getAtPath(writtenConfig(brandRoot), path) !== undefined
    || closesPath(writtenConfig(companyRoot), path));

  return inBrand ? answerHome(context, undefined, CONFIG_FILE) : home;
}

/**
 * Throw the editor's reason when a value could not be saved at this path. It writes nothing.
 *
 * @param {Object} context - Handler context ({ brandRoot, companyRoot }).
 * @param {string} path - Dot path (see @omega.js/config edit paths)
 * @param {*} value - A value of the kind that will be saved
 */
function requireWritable(context, path, value) {
  writeConfigValues(configHome(context, path, value).root, { [path]: value }, { dryRun: true });
}

/**
 * Write resolved values, each into the omega.json5 it belongs in. Already-equal values
 * are skipped by the editor, so calling this on every run is idempotent and
 * reruns leave the file byte-identical. Dry-run reports what would land and
 * touches nothing.
 *
 * @param {Object} context - Handler context ({ brandRoot, companyRoot, options }).
 * @param {Object<string, *>} edits - Dot-path → value (see @omega.js/config
 *   edit paths: dots, `[0]` positions, and [key=value] array matchers).
 * @returns {string[]} The paths actually written (empty on dry-run or no-op).
 */
function writeBrandConfig(context, edits) {
  const dryRun = context.options?.dryRun || false;
  const answers = Object.entries(edits).map(([path, value]) => ({ path, value, home: configHome(context, path, value) }));
  const written = [];

  // The company's file first: when it cannot be written, the brand's stays as it was
  for (const shared of [true, false]) {
    const group = answers.filter(({ home }) => isShared(context, home) === shared);
    if (group.length === 0) continue;

    const [{ home }] = group;
    const { applied } = writeConfigValues(home.root, Object.fromEntries(group.map(({ path, value }) => [path, value])), { dryRun });
    if (applied.length === 0) continue;

    if (dryRun) {
      dryRunPlan(`write ${applied.join(', ')} to ${home.place}`);
      continue;
    }

    console.log(`      ${chalk.green('✓')} ${home.place} ← ${chalk.cyan(applied.join(', '))}${savedFor(context, home)}`);
    written.push(...applied);
  }

  return written;
}

module.exports = { writeBrandConfig, requireWritable, configHome, writtenConfig };
