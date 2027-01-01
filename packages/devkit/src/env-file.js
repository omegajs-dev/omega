/**
 * The env file's ONE name: every layer's base file (company, brand, target),
 * the backend stage's composed `dist/.env`, a runner's own `.env`, and the
 * marker engine's `.env` flavor all spell it through here.
 *
 * Stdlib-only (no imports at all), so every host can vendor it and
 * @omega.js/config can require it with no cycle.
 */

/**
 * The env file's name.
 *
 * @type {string}
 */
const ENV_FILE = '.env';

/**
 * Whether a name is an env file's, the base file or an overlay (`.env.production`), as every
 * brand's `.gitignore` names them: what holds secrets and never travels with shared files.
 *
 * @param {string} name - A file's or a folder's own name, without the path to it.
 * @returns {boolean}
 */
function isEnvFile(name) {
  return name === ENV_FILE || name.startsWith(`${ENV_FILE}.`);
}

module.exports = { ENV_FILE, isEnvFile };
