/**
 * The gone `omega test` flags, with no dependency, so a CLI's parse can read
 * them without loading the kit's runner.
 */

// The gone value-less flags: every CLI parse declares them value-less,
// so one never takes the path or scope after it as its value.
const GONE_SWITCHES = ['offline', 'seed-campaigns'];

// The gone `omega test` flags: the verb refuses each by name rather than ignore it.
const GONE_FLAGS = ['layer', 'reporter', 'isolation', 'root', 'log', ...GONE_SWITCHES];

module.exports = { GONE_FLAGS, GONE_SWITCHES };
