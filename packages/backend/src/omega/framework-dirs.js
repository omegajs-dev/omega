/**
 * The framework's own route, schema and job trees, the route path a request
 * names in them, which files make a folder a route, and which routes of the
 * staged folder are the company's: a leaf every reader loads at its top, the
 * pipeline, the router, the custom server, the MCP tools, the background jobs
 * and the stage.
 */
const path = require('path');
const jetpack = require('fs-jetpack');

const FRAMEWORK_ROUTES_DIR = path.resolve(__dirname, './routes');
const FRAMEWORK_SCHEMAS_DIR = path.resolve(__dirname, './schemas');
const FRAMEWORK_JOBS_DIR = path.resolve(__dirname, './jobs');

// The HTTP method files a route directory may carry (index.js serves every method)
const METHOD_FILES = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head'];

// The names of the company's routes, a JSON list the stage writes into dist/
const COMPANY_ROUTES_FILE = 'company-routes.json';
// Those of that list the brand has a route of its own for: there is no such file with none
const BRAND_ROUTES_FILE = 'brand-routes.json';

// A company's address below the framework's prefix, a closing slash allowed
const COMPANY_ROUTE = /^company\/(.+?)\/?$/;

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
 * Whether a file of a route's folder answers requests, which is what makes the folder a route.
 * Any other there is a helper.
 * @param {string} name - the file's own name (`post.js`).
 * @returns {boolean}
 */
function isRouteFile(name) {
  return name === 'index.js' || METHOD_FILES.some((method) => name === `${method}.js`);
}

/**
 * Whether one of the staged lists of route names holds a name.
 * @param {string} file - COMPANY_ROUTES_FILE or BRAND_ROUTES_FILE.
 * @param {string} name - the route's name.
 * @param {string} cwd - the consumer's staged folder.
 * @returns {boolean} false too where the stage wrote no such list.
 */
function isListed(file, name, cwd) {
  return (jetpack.read(path.join(cwd, file), 'json') || []).includes(name);
}

/**
 * The company's route a route path names. A brand's own route is on no list, so it gets no
 * second address there.
 * @param {string} routePath - the path below the framework's prefix (`company/articles`).
 * @param {string} cwd - the consumer's staged folder.
 * @returns {string|null} the route's name (`articles`), or null.
 */
function companyRouteOf(routePath, cwd) {
  const name = routePath.match(COMPANY_ROUTE)?.[1];

  return name && isListed(COMPANY_ROUTES_FILE, name, cwd) ? name : null;
}

/**
 * Whether the brand has a route of its own under a name of the company's, which then keeps
 * the address a route of the brand has.
 * @param {string} name - the route's name, as companyRouteOf() answers it.
 * @param {string} cwd - the consumer's staged folder.
 * @returns {boolean}
 */
function isBrandRoute(name, cwd) {
  return isListed(BRAND_ROUTES_FILE, name, cwd);
}

/**
 * The company's route served at a path, which stands under the framework's prefix alone.
 * @param {string} servedPath - the HTTP path as served (`/omega/company/articles`).
 * @param {string} cwd - the consumer's staged folder.
 * @returns {string|null} the route's name, or null.
 */
function servedCompanyRoute(servedPath, cwd) {
  return FRAMEWORK_PREFIX.test(servedPath)
    ? companyRouteOf(resolveRoutePath({ path: servedPath }), cwd)
    : null;
}

/**
 * The schemas folder of the route served at a path: the framework's under its
 * prefix, else the consumer's own, where a company's schemas are staged too.
 * @param {string} servedPath - the HTTP path as served (`/omega/admin/firestore`, `/notes`).
 * @param {string} cwd - the consumer's staged folder.
 * @returns {string} the folder.
 */
function schemasDirOf(servedPath, cwd) {
  return FRAMEWORK_PREFIX.test(servedPath) && !servedCompanyRoute(servedPath, cwd)
    ? FRAMEWORK_SCHEMAS_DIR
    : path.join(cwd, 'schemas');
}

module.exports = {
  FRAMEWORK_ROUTES_DIR,
  FRAMEWORK_SCHEMAS_DIR,
  FRAMEWORK_JOBS_DIR,
  METHOD_FILES,
  COMPANY_ROUTES_FILE,
  BRAND_ROUTES_FILE,
  isRouteFile,
  resolveRoutePath,
  companyRouteOf,
  isBrandRoute,
  servedCompanyRoute,
  schemasDirOf,
};
