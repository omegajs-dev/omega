/**
 * Every flag an `omega test` line may carry, in one list for every verb: a brand
 * root hands each flag it does not own to every target. Any other is refused by
 * name. Stdlib plus the camelCase rule, so the verb table and a CLI's parse
 * read it without loading the kit's runner.
 */

const { camelTwins } = require('../camel-case.js');

// The flags that take no value: `--continue` is the backend's target checks',
// `--test` and `-t` the verb's own flag spellings.
const RUN_SWITCHES = ['extended', 'continue', 'test', 't'];

// Every flag a run takes: `--key` and `--webhook-key` are the backend's, and every verb takes `--yes`.
const RUN_FLAGS = ['target', 'scope', 'filter', 'pool', 'lane', 'key', 'webhook-key', 'yes', ...RUN_SWITCHES];

// What `omega test` takes on every target and at a brand root: the tail of every refusal it prints.
const RUN_USAGE = 'a run takes omega test [--target=<names>] [--scope=brand|framework|all] [--filter=<text>] [--pool=<n>] [paths]';

/**
 * The one line refusing a flag `omega test` does not take, for the first the argv carries.
 * @param {object} options - The verb's parsed argv.
 * @returns {string|null} The refusal line, or null when every flag is one a run takes.
 */
function unknownFlagRefusal(options) {
  const twins = camelTwins(options);
  const flag = Object.keys(options).find((name) => (
    name !== '_' && options[name] !== undefined && !RUN_FLAGS.includes(name) && !twins.has(name)
  ));
  if (flag === undefined) return null;
  return `omega test refuses ${flag.length === 1 ? '-' : '--'}${flag}: ${RUN_USAGE}`;
}

module.exports = { RUN_SWITCHES, RUN_USAGE, unknownFlagRefusal };
