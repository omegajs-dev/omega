/**
 * The framework's own route and schema trees, and the route path a request
 * names in them: a leaf every reader loads at its top, the router, the custom
 * server and the MCP tools.
 */
const path = require('path');

const FRAMEWORK_ROUTES_DIR = path.resolve(__dirname, './routes');
const FRAMEWORK_SCHEMAS_DIR = path.resolve(__dirname, './schemas');

/**
 * The route path of a request: its path with the `/omega/` or `/omega_api/`
 * (direct Cloud Function URL) prefix stripped, else with the leading slash
 * stripped. The prefix must be a WHOLE first segment (longest alternative
 * first, then a slash or the end of the path), so /omega_api/… is never eaten
 * by `omega` and /omegatron/… is not a prefixed path at all.
 * @param {object} req - the request (only `req.path` is read).
 * @returns {string} the route path (e.g. /omega/user/sign-up → user/sign-up).
 */
function resolveRoutePath(req) {
  const urlPath = req.path || '';

  return urlPath
    .replace(/^\/(omega_api|omega)(\/|$)/, '')
    .replace(/^\//, '');
}

module.exports = { FRAMEWORK_ROUTES_DIR, FRAMEWORK_SCHEMAS_DIR, resolveRoutePath };
