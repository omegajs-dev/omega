/**
 * The gone `omega test` flags, with no dependency, so a CLI's parse can read
 * them without loading the kit's runner.
 */

// The gone value-less flags: every CLI parse declares them value-less,
// so one never takes the path or scope after it as its value.
const GONE_SWITCHES = ['offline', 'seed-campaigns'];

// The gone `omega test` flags: the verb refuses each by name rather than ignore it.
const GONE_FLAGS = ['layer', 'reporter', 'isolation', 'root', 'log', ...GONE_SWITCHES];

// What `omega test` takes on every target and at a brand root: the tail of every refusal it prints.
const RUN_USAGE = 'a run takes omega test [--target=<names>] [--scope=brand|framework|all] [--filter=<text>] [paths]';

/**
 * The one line refusing a gone `omega test` flag, for the first the argv carries.
 * @param {object} options - The verb's parsed argv.
 * @returns {string|null} The refusal line, or null when the argv carries none of them.
 */
function goneFlagRefusal(options) {
  const flag = GONE_FLAGS.find((name) => options[name] !== undefined);
  return flag === undefined ? null : `omega test refuses --${flag}: ${RUN_USAGE}`;
}

module.exports = { GONE_FLAGS, GONE_SWITCHES, RUN_USAGE, goneFlagRefusal };
