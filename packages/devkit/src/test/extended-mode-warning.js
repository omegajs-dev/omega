// TEST_EXTENDED_MODE warning: SSOT for consistent messaging across the frameworks.
//
// `TEST_EXTENDED_MODE` is the shared, unprefixed env var that opts a test run into
// hitting REAL external services instead of skipping/stubbing them. Off by default so
// `npx omega test` stays fast and offline-safe. Each framework may pass its own detail
// lines describing what "real calls" means on its surface; the headline is shared.

// The detail lines when a framework passes none of its own.
const EXTENDED_MODE_LINES = ['Suites call REAL external services instead of skipping them.'];

/**
 * Build the warning-line array printed (and teed to logs/test.log) by each
 * framework's test command when TEST_EXTENDED_MODE is on.
 *
 * @param {string[]} [detailLines] - Framework-specific lines describing the blast radius (default the generic one)
 * @returns {string[]} Headline + detail lines
 */
function makeExtendedModeWarning(detailLines = EXTENDED_MODE_LINES) {
  return [
    '⚠️⚠️⚠️  WARNING: TEST_EXTENDED_MODE IS TRUE  ⚠️⚠️⚠️',
    ...detailLines,
  ];
}

/**
 * A verb's `--extended`: set TEST_EXTENDED_MODE for the run and every child
 * it starts, then hand each warning line to `warn`.
 *
 * @param {function(string): void} warn - Prints one line (the verb's logger)
 * @param {string[]} [detailLines] - As makeExtendedModeWarning takes them
 * @param {object} [options]
 * @param {object} [options.env] - The run's environment, which it is set on (default: process.env)
 */
function startExtendedMode(warn, detailLines, { env = process.env } = {}) {
  env.TEST_EXTENDED_MODE = 'true';
  makeExtendedModeWarning(detailLines).forEach((line) => warn(line));
}

module.exports = { makeExtendedModeWarning, startExtendedMode };
