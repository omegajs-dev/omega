const path = require('path');
const jetpack = require('fs-jetpack');
const { defaultExport } = require('@omega.js/devkit/run-consumer-hook');
const safeCompare = require('../omega/helpers/safe-compare.js');
const { toJsonSchema } = require('../omega/helpers/schema.js');
const Settings = require('../omega/services/settings.js');
const { FRAMEWORK_SCHEMAS_DIR, resolveRoutePath } = require('../omega/framework-dirs.js');

const ROLE_HIERARCHY = {
  admin: ['admin', 'user', 'public'],
  user: ['user', 'public'],
  public: ['public'],
};

/**
 * Whether a key is the admin key (OMEGA_ADMIN_KEY) of `env`, compared in constant time.
 */
function isAdminKey(key, { env = process.env } = {}) {
  return safeCompare(key, env.OMEGA_ADMIN_KEY);
}

/**
 * Classify a Bearer token into a role without hitting the database.
 * Actual validation happens at the route level when a tool is called.
 * `env` is the env object the admin key is read from (default `process.env`).
 */
function resolveAuthInfo(token, { env } = {}) {
  if (isAdminKey(token, { env })) {
    return { role: 'admin', authType: 'adminKey', token };
  }

  if (token) {
    return { role: 'user', authType: 'userToken', token };
  }

  return { role: 'public', authType: 'none', token: '' };
}

/**
 * Filter tools to only those visible for a given role.
 * admin → all, user → user + public, public → public only.
 */
function filterToolsByRole(tools, role) {
  const allowed = ROLE_HIERARCHY[role] || ROLE_HIERARCHY.public;

  return tools.filter((tool) => allowed.includes(tool.role || 'admin'));
}

/**
 * Load consumer MCP tools from the staged `dist/mcp.js` (authored at
 * `src/mcp.js`, an ES module whose default export is the array) if it exists.
 * Returns an empty array when there is no cwd, when the file doesn't exist, and
 * when a tool lacks `name` or `description`, or both `path` and `handler` (that
 * one logged). A file that fails to load throws naming the file, its cause
 * kept; so does one that is not an ES module whose default export is an array
 * (devkit's one read), and a route tool's `path` without the leading slash
 * (the HTTP path as served, `/notes`).
 */
function loadConsumerTools(cwd) {
  if (!cwd) {
    return [];
  }

  const mcpPath = path.join(cwd, 'mcp.js');

  if (!jetpack.exists(mcpPath)) {
    return [];
  }

  let loaded;

  try {
    loaded = require(mcpPath);
  } catch (error) {
    throw new Error(`[@omega.js/backend:mcp] ${mcpPath} failed to load: ${error.message}`, { cause: error });
  }

  const consumerTools = defaultExport(mcpPath, loaded, 'array');

  for (const tool of consumerTools) {
    if (!tool.name || !tool.description) {
      console.error(`[@omega.js/backend:mcp] Consumer tool missing name or description:`, tool);
      return [];
    }

    if (!tool.path && !tool.handler) {
      console.error(`[@omega.js/backend:mcp] Consumer tool "${tool.name}" must have a path or handler`);
      return [];
    }

    // A relative path would reach the host root unprefixed and 404 on every call
    if (tool.path && !String(tool.path).startsWith('/')) {
      throw new Error(`[@omega.js/backend:mcp] Consumer tool "${tool.name}" path "${tool.path}" must be the HTTP path as served, starting with "/" (e.g. "/notes")`);
    }

    tool.role = tool.role || 'admin';
    tool._consumer = true;
  }

  return consumerTools;
}

/**
 * Merge built-in and consumer tools into a Map.
 * Consumer tools with the same name override built-ins.
 */
function buildToolMap(builtinTools, consumerTools) {
  const map = new Map();

  for (const tool of builtinTools) {
    map.set(tool.name, tool);
  }

  for (const tool of consumerTools) {
    map.set(tool.name, tool);
  }

  return map;
}

/**
 * A built-in tool's inputs: the JSON Schema of the route schema its call is
 * validated against, named by the router's own resolveRoutePath(), so the tool
 * offers exactly what the route takes.
 * @param {object} tool - `{ method, path }`: the method as a tool writes it
 *   (`GET`) and the path as served (`/omega/admin/firestore`)
 * @returns {object} The declaration as JSON Schema (toJsonSchema()), read as
 *   Settings.resolve() reads it, for a signed-out caller with an empty request
 * @throws {Error} When the route has no schema file, as declarationOf() throws
 */
function routeInputSchema({ method, path: servedPath }) {
  return toJsonSchema(Settings.declarationOf({ dir: FRAMEWORK_SCHEMAS_DIR, schema: resolveRoutePath({ path: servedPath }), request: { method } }));
}

/**
 * The built-in tools, each given its route schema's inputs (routeInputSchema()).
 * @param {object[]} tools - The built-in tool definitions, none typing an `inputSchema`
 * @returns {object[]} A new list, each tool with its `inputSchema`
 * @throws {Error} When a tool types its own `inputSchema`, naming it
 */
function withRouteInputs(tools) {
  return tools.map((tool) => {
    if (Object.hasOwn(tool, 'inputSchema')) {
      throw new Error(`[@omega.js/backend:mcp] Built-in tool "${tool.name}" types its own inputSchema: a built-in tool's inputs are its route schema's`);
    }

    return { ...tool, inputSchema: routeInputSchema(tool) };
  });
}

/**
 * Answer a request with a JSON body (the MCP HTTP surface's one JSON door:
 * handler.js and oauth.js both answer through it).
 */
function sendJson(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

module.exports = {
  isAdminKey,
  resolveAuthInfo,
  filterToolsByRole,
  loadConsumerTools,
  buildToolMap,
  routeInputSchema,
  withRouteInputs,
  sendJson,
  ROLE_HIERARCHY,
};
