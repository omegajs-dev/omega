const path = require('path');
const jetpack = require('fs-jetpack');
const { defaultExport } = require('@omega.js/devkit/run-consumer-hook');
const safeCompare = require('../omega/helpers/safe-compare.js');
const { toJsonSchema } = require('../omega/helpers/schema.js');
const Settings = require('../omega/services/settings.js');
const { resolveRoutePath, servedCompanyRoute, schemasDirOf } = require('../omega/framework-dirs.js');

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
 * (devkit's one read), a route tool's `path` without the leading slash (the
 * HTTP path as served, `/notes`), and a tool withRouteInputs() refuses.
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

  return withRouteInputs(consumerTools, { cwd, label: 'Consumer' });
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
 * A route tool's inputs: the JSON Schema of the route schema its call is
 * validated against, so the tool offers exactly what the route takes.
 * @param {object} tool - `{ method, path, schema }`: the method as a tool writes it (`GET`), the
 *   path as served (`/notes`), and the schema's name when it is not the route's
 * @param {object} [options] - `{ cwd }`: the consumer's staged folder, for a route of its own or its company's
 * @returns {object} The declaration as JSON Schema (toJsonSchema()), read as
 *   Settings.resolve() reads it, for a signed-out caller with an empty request
 * @throws {Error} When the route has no schema file, as declarationOf() throws
 */
function routeInputSchema({ method, path: servedPath, schema }, { cwd } = {}) {
  const name = schema ?? servedCompanyRoute(servedPath, cwd) ?? resolveRoutePath({ path: servedPath });

  return toJsonSchema(Settings.declarationOf({ dir: schemasDirOf(servedPath, cwd), schema: name, request: { method } }));
}

/**
 * Give each route tool its route schema's inputs (routeInputSchema()).
 * @param {object[]} tools - The tool definitions; one with no `path` is answered as it is
 * @param {object} [options] - `{ cwd, label }`: the consumer's staged folder, and whose tools a refusal names
 * @returns {object[]} A new list, each route tool a new object with its `inputSchema`
 * @throws {Error} Naming the tool, when a route tool also has a `handler`, types its own
 *   `inputSchema`, or names a route whose schema cannot be read (the cause kept)
 */
function withRouteInputs(tools, { cwd, label = 'Built-in' } = {}) {
  return tools.map((tool) => {
    if (!tool.path) {
      return tool;
    }

    const named = `[@omega.js/backend:mcp] ${label} tool "${tool.name}"`;

    if (tool.handler) {
      throw new Error(`${named} names both a path and a handler: give it one`);
    }

    if (Object.hasOwn(tool, 'inputSchema')) {
      throw new Error(`${named} types its own inputSchema: a route tool's inputs are its route schema's`);
    }

    try {
      return { ...tool, inputSchema: routeInputSchema(tool, { cwd }) };
    } catch (error) {
      throw new Error(`${named} cannot read its route's schema: ${error.message}`, { cause: error });
    }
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
