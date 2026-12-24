/**
 * The desktop target's ONE env load, for both boots: the CLI (`src/cli.js`) and gulp
 * (`src/gulp/main.js`, its own process under `npm start`). A signing path is derived once,
 * here, and every reader after it reads the answer instead of deriving its own.
 *
 * The lines it prints name PATHS, never contents. WHEN they print is the caller's: gulp
 * holds them until its log tee is attached, so build.log carries them.
 */
const { loadEnv } = require('@omega.js/config');
const { deriveSigningEnv } = require('@omega.js/devkit/signing-env');

/**
 * Load the `.env` cascade for a desktop target and find its signing files.
 *
 * @param {string} projectRoot - The target root.
 * @param {object} [options]
 * @param {object} [options.logger] - `{ log, warn }`; the result is reported at
 *   once when given, and handed back for the caller to report otherwise.
 * @param {object} [options.env] - The env map to populate (default process.env).
 * @returns {{ derived: Array<{ key: string, value: string }>, problems: Array<{ key: string, reason: string }> }}
 * @throws {Error} A refusal, which stops the verb: a signing key's path climbs out of its level.
 */
function loadDesktopEnv(projectRoot, { logger, env = process.env } = {}) {
  // The cascade first (shell > target .env > brand .env > company .env). The
  // target name keeps the shared levels to desktop's keys and delivers the renames.
  loadEnv(projectRoot, { target: 'desktop', env });

  const result = deriveSigningEnv({ env, targetDir: projectRoot });

  if (logger) {
    reportSigningEnv(result, logger);
  }

  return result;
}

/**
 * Say what the derivation answered: one line per key, paths only.
 *
 * @param {{ derived: Array, problems: Array }} result - What loadDesktopEnv returned.
 * @param {object} logger - `{ log, warn }`.
 */
function reportSigningEnv({ derived, problems }, logger) {
  for (const { key, value } of derived) {
    logger.log(`${key} derived from ${value}`);
  }

  // A file that cannot be found or used is never silent, so the next rung's error is not
  // the first anyone hears of it. A typed path keeps its value; a file of the signing tree
  // leaves its key unset, and Keychain discovery stays the default.
  for (const { key, reason } of problems) {
    logger.warn(`${key} not derived: ${reason}`);
  }
}

module.exports = { loadDesktopEnv, reportSigningEnv };
