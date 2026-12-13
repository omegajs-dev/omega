/**
 * Every flag an `omega test` line may carry, in one list for every verb: a brand
 * root hands each flag it does not own to every target. Any other is refused by
 * name. No dependency, so the verb table and a CLI's parse read it without
 * loading the kit's runner.
 */

// The flags that take no value: `--continue` is the backend's target checks',
// `--cached-only` web's build's, `--test` and `-t` the verb's own flag spellings.
const RUN_SWITCHES = ['extended', 'cached-only', 'continue', 'test', 't'];

// Every flag a run takes: `--key` and `--webhook-key` are the backend's.
const RUN_FLAGS = ['target', 'scope', 'filter', 'pool', 'lane', 'key', 'webhook-key', ...RUN_SWITCHES];

// What `omega test` takes on every target and at a brand root: the tail of every refusal it prints.
const RUN_USAGE = 'a run takes omega test [--target=<names>] [--scope=brand|framework|all] [--filter=<text>] [--pool=<n>] [paths]';

/**
 * The one line refusing a flag `omega test` does not take, for the first the argv carries.
 * @param {object} options - The verb's parsed argv.
 * @returns {string|null} The refusal line, or null when every flag is one a run takes.
 */
function unknownFlagRefusal(options) {
  const flag = Object.keys(options).find((name) => {
    if (name === '_' || options[name] === undefined || RUN_FLAGS.includes(name)) return false;
    // The parse writes each kebab flag under its camel spelling too, which is no flag of its own
    const kebab = name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    return kebab === name || !(kebab in options);
  });
  if (flag === undefined) return null;
  return `omega test refuses ${flag.length === 1 ? '-' : '--'}${flag}: ${RUN_USAGE}`;
}

module.exports = { RUN_SWITCHES, RUN_USAGE, unknownFlagRefusal };
