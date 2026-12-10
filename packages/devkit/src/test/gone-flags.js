/**
 * The gone `omega test` flags, with no dependency, so a CLI's parse can read
 * them without loading the kit's runner.
 */

// The gone value-less flags: every CLI parse declares them value-less,
// so one never takes the path or scope after it as its value.
const GONE_SWITCHES = ['offline', 'seed-campaigns'];

// The gone `omega test` flags: the verb refuses each by name rather than ignore it.
const GONE_FLAGS = ['layer', 'reporter', 'isolation', 'root', 'log', ...GONE_SWITCHES];

// What a target's `omega test` takes: the tail of every refusal it prints.
const RUN_USAGE = 'a run takes suite paths, [paths] [--filter=<text>]';

/**
 * The one line refusing a gone `omega test` flag, for the first of `names` the argv carries.
 * @param {object} options - The verb's parsed argv.
 * @param {string[]} [names] - The gone flags this verb refuses (default `GONE_FLAGS`, every one).
 * @param {string} [usage] - What this verb takes, the line's tail (default `RUN_USAGE`, a target's).
 * @returns {string|null} The refusal line, or null when the argv carries none of them.
 */
function goneFlagRefusal(options, names = GONE_FLAGS, usage = RUN_USAGE) {
  const flag = names.find((name) => options[name] !== undefined);
  return flag === undefined ? null : `omega test refuses --${flag}: ${usage}`;
}

module.exports = { GONE_FLAGS, GONE_SWITCHES, RUN_USAGE, goneFlagRefusal };
