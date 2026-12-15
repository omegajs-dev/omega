/**
 * Where the router reads and writes.
 *
 * Two layers, one direction: the BUNDLED defaults ship inside the package
 * (read-only: for a consumer they live in node_modules), and the OVERLAY
 * under `<omega home>/mcp-router/` is the only thing anything ever writes.
 *
 * Two settings move the overlay's parts:
 *   MCP_ROUTER_SERVERS_DIR: overrides the overlay servers dir
 *   MCP_ROUTER_ENV_FILE: overrides the overlay .env path
 */

const path = require('node:path');
const { ENV_FILE } = require('@omega.js/devkit/env-file');
const { omegaHome } = require('@omega.js/devkit/omega-home');

// lib/paths.js → the package root is two levels up (from src/ and dist/ alike).
const PACKAGE_ROOT = path.join(__dirname, '..', '..');

const BUNDLED_SERVERS_DIR = path.join(PACKAGE_ROOT, 'servers');

/**
 * The overlay's root, inside the omega home (`OMEGA_HOME`, else `~/.omega`).
 *
 * @param {object} [options]
 * @param {object} [options.env] - The environment the home is read from (default: process.env)
 * @returns {string} Absolute path
 */
function overlayRoot({ env = process.env } = {}) {
  return path.join(omegaHome({ env }), 'mcp-router');
}

/**
 * The overlay servers dir.
 *
 * @param {object} [options]
 * @param {object} [options.env] - The environment the setting is read from (default: process.env)
 * @returns {string} Absolute path
 */
function overlayServersDir({ env = process.env } = {}) {
  return env.MCP_ROUTER_SERVERS_DIR || path.join(overlayRoot({ env }), 'servers');
}

/**
 * The .env file secrets interpolate from.
 *
 * @param {object} [options] - `env`, as overlayServersDir takes it
 * @returns {string} Absolute path (the file need not exist)
 */
function envFile({ env = process.env } = {}) {
  return env.MCP_ROUTER_ENV_FILE || path.join(overlayRoot({ env }), ENV_FILE);
}

module.exports = { PACKAGE_ROOT, BUNDLED_SERVERS_DIR, overlayRoot, overlayServersDir, envFile };
