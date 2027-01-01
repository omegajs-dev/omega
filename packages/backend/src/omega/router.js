/**
 * The router: an incoming request's URL to a route path, and a route path to
 * what serves it (the MCP endpoint, a route of the brand's company under
 * `/omega/company/*`, else a framework route). A consumer route rides its own
 * Cloud Function and hosting rewrite (`omega.routes.run()`), never this dispatch.
 */
const pipeline = require('./pipeline.js');
const { FRAMEWORK_ROUTES_DIR, FRAMEWORK_SCHEMAS_DIR, resolveRoutePath, companyRouteOf } = require('./framework-dirs.js');
const { sendJson } = require('../mcp/utils.js');

/**
 * Check if a routePath is an MCP-related route and normalize it.
 * Handles /omega/mcp/* paths and /.well-known/oauth-* discovery.
 *
 * @param {string} routePath - Resolved route path from resolveRoutePath()
 * @returns {string|null} - Normalized MCP route path, or null if not MCP
 */
function resolveMcpRoutePath(routePath) {
  // Direct MCP paths (via /mcp/* or /omega/mcp/*)
  if (routePath === 'mcp' || routePath.startsWith('mcp/')) {
    return routePath;
  }

  // OAuth discovery (via /.well-known/oauth-*)
  if (routePath === '.well-known/oauth-protected-resource'
    || routePath === '.well-known/oauth-authorization-server') {
    return routePath;
  }

  // Root-level OAuth paths: Claude Chat sends these directly
  // regardless of what the discovery endpoints return
  if (routePath === 'authorize') {
    return 'mcp/authorize';
  }
  if (routePath === 'token') {
    return 'mcp/token';
  }
  if (routePath === 'register') {
    return 'mcp/register';
  }

  return null;
}

/**
 * Serve one `omega_api` request: the MCP endpoint bypasses the pipeline, all but
 * its check of the address, and speaks its protocol directly; everything else runs
 * the pipeline, against the staged route a company's address names, else against the
 * framework's route of that name.
 * @param {object} omega - the Omega instance.
 * @param {object} req - the request.
 * @param {object} res - the response.
 * @returns {*} the dispatch's result.
 */
function dispatch(omega, req, res) {
  const routePath = resolveRoutePath(req);
  const mcpRoutePath = resolveMcpRoutePath(routePath);

  if (mcpRoutePath) {
    return pipeline.cors(req, res, async () => {
      // cors() drops what this callback returns, so a throw left here is never answered
      try {
        if (pipeline.refuseWrongAddress({ omega, req, res })) {
          return;
        }

        // handler.js loads the heavy MCP SDK, so only the MCP route pays for it
        const { handleMcpRoute } = require('../mcp/handler.js');

        await handleMcpRoute(req, res, { omega, routePath: mcpRoutePath });
      } catch (error) {
        // Who calls could not be looked up (a 503, "try again"), or their account is turned off
        // (a 401). Any other error is a 500, whatever its code
        const code = [401, 503].includes(error.code) ? error.code : 500;

        // Never respond(), which reports too: the answer below is MCP's own form. A 401 is a
        // line of the log alone, as every 4xx, and names the account it refused
        omega.logger.forUser(error.uid).report(error, { code });

        if (res.headersSent) {
          res.end();
          return;
        }

        sendJson(res, code, { jsonrpc: '2.0', error: { code: -32603, message: error.message } });
      }
    });
  }

  const companyRoute = companyRouteOf(routePath, omega.cwd);

  // No options: the folders and the settings are those a brand's own route has by default
  if (companyRoute) {
    return pipeline.run(omega, companyRoute, req, res);
  }

  return pipeline.run(omega, routePath, req, res, {
    routesDir: FRAMEWORK_ROUTES_DIR,
    schemasDir: FRAMEWORK_SCHEMAS_DIR,
    schema: routePath,
  });
}

module.exports = {
  resolveMcpRoutePath,
  dispatch,
};
