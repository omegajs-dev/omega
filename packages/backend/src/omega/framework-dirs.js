/**
 * The framework's own route, schema and job trees, and the route path a request
 * names in them: a leaf every reader loads at its top, the router, the custom
 * server, the MCP tools and the background jobs.
 */
const path = require('path');

const FRAMEWORK_ROUTES_DIR = path.resolve(__dirname, './routes');
const FRAMEWORK_SCHEMAS_DIR = path.resolve(__dirname, './schemas');
const FRAMEWORK_JOBS_DIR = path.resolve(__dirname, './jobs');

// The framework's prefix, `/omega` or `/omega_api` (direct Cloud Function URL), as a
// WHOLE first segment (longest alternative first, then a slash or the end of the path):
// /omega_api/… is never eaten by `omega`, and /omegatron/… is not a prefixed path at all.
const FRAMEWORK_PREFIX = /^\/(omega_api|omega)(\/|$)/;

/**
 * The route path of a request: its path with the framework's prefix stripped,
 * else with the leading slash stripped.
 * @param {object} req - the request (only `req.path` is read).
 * @returns {string} the route path (e.g. /omega/user/sign-up → user/sign-up).
 */
function resolveRoutePath(req) {
  const urlPath = req.path || '';

  return urlPath
    .replace(FRAMEWORK_PREFIX, '')
    .replace(/^\//, '');
}

/**
 * The schemas folder of the route served at a path: the framework's under its
 * prefix, else the consumer's own.
 * @param {string} servedPath - the HTTP path as served (`/omega/admin/firestore`, `/notes`).
 * @param {string} cwd - the consumer's staged folder.
 * @returns {string} the folder.
 */
function schemasDirOf(servedPath, cwd) {
  return FRAMEWORK_PREFIX.test(servedPath)
    ? FRAMEWORK_SCHEMAS_DIR
    : path.join(cwd, 'schemas');
}

module.exports = { FRAMEWORK_ROUTES_DIR, FRAMEWORK_SCHEMAS_DIR, FRAMEWORK_JOBS_DIR, resolveRoutePath, schemasDirOf };
