/**
 * The ONE machine home OMEGA keeps its per-machine state in: the brand list
 * (`@omega.js/config`), this computer's copy of the push keys (push-keys.js), the
 * MCP router's overlay (`@omega.js/mcp-router`). Every reader resolves it here, on
 * each call, so `OMEGA_HOME` moves all of it at once.
 */

const os = require('node:os');
const path = require('node:path');

/**
 * The machine home: `OMEGA_HOME`, else `~/.omega`.
 *
 * @param {object} [options]
 * @param {object} [options.env] - The environment the setting is read from (default: process.env).
 * @returns {string} Absolute path.
 */
function omegaHome({ env = process.env } = {}) {
  return env.OMEGA_HOME || path.join(os.homedir(), '.omega');
}

module.exports = { omegaHome };
