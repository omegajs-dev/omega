#!/usr/bin/env node

/**
 * The stdio MCP server: a running backend's routes as MCP tools (docs/backend/mcp.md).
 *
 *   npx omega mcp                    # admin with OMEGA_ADMIN_KEY, public-only without
 *   npx omega mcp --token <api-key>  # user-level
 *
 * OMEGA_BACKEND_URL names the server; the default is the classic hosting port on
 * localhost.
 */
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const BEMClient = require('./client.js');
const { callTool } = require('./call-tool.js');
const builtinTools = require('./tools/index.js');
const { resolveAuthInfo, filterToolsByRole, loadConsumerTools, buildToolMap } = require('./utils.js');
const { PACKAGE_JSON } = require('../utils/package-root.js');
const { CLASSIC_PORTS } = require('@omega.js/config');

// The local backend a session talks to when nothing names one.
const DEFAULT_BASE_URL = `http://localhost:${CLASSIC_PORTS.hosting}`;

/**
 * Start the MCP server
 * @param {object} options
 * @param {string} options.baseUrl - @omega.js/backend server URL
 * @param {string} options.adminKey - Admin API key
 * @param {string} options.userToken - User API key (for user-level connections)
 * @param {string} options.cwd - The staged dist/ directory (for consumer tool discovery)
 * @param {object} [options.env] - The env object the server URL and the keys are read from (default `process.env`)
 */
async function startServer(options) {
  options = options || {};

  const { env = process.env } = options;
  const baseUrl = options.baseUrl
    || env.OMEGA_BACKEND_URL
    || DEFAULT_BASE_URL;
  const adminKey = options.adminKey
    || env.OMEGA_ADMIN_KEY
    || '';
  const userToken = options.userToken || '';

  // Determine auth role
  const token = adminKey || userToken || '';
  const authInfo = resolveAuthInfo(token, { env });

  if (authInfo.role === 'public') {
    console.error('[@omega.js/backend:mcp] No key or token set. Only public tools will be available.');
  }

  // Build client with appropriate auth
  const client = new BEMClient({
    baseUrl,
    adminKey: authInfo.role === 'admin' ? token : '',
    userToken: authInfo.role === 'user' ? token : '',
  });

  // Load and merge consumer tools (consumer overrides win)
  const consumerTools = loadConsumerTools(options.cwd);
  const toolMap = buildToolMap(builtinTools, consumerTools);
  const allTools = Array.from(toolMap.values());

  // Filter by role
  const visibleTools = filterToolsByRole(allTools, authInfo.role);

  // Create the MCP server
  const server = new Server(
    {
      name: PACKAGE_JSON.name,
      version: PACKAGE_JSON.version,
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  // Handle tools/list — return role-filtered tool definitions
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: visibleTools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: tool.annotations,
      })),
    };
  });

  // Handle tools/call — execute the requested tool
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const tool = toolMap.get(name);

    if (!tool || !visibleTools.some((t) => t.name === name)) {
      return {
        content: [{ type: 'text', text: `Unknown tool: ${name}` }],
        isError: true,
      };
    }

    // Handler-based consumer tools require HTTP transport
    if (tool.handler && !tool.path) {
      return {
        content: [{ type: 'text', text: `Tool "${name}" requires HTTP transport (handler-based tools cannot run over stdio).` }],
        isError: true,
      };
    }

    // A route tool over stdio: no request Context exists, and the handler
    // branch was refused above, so only the client is handed over
    return callTool({ tool, client, args });
  });

  // Connect via stdio transport
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Log to stderr (stdout is reserved for MCP protocol)
  console.error(`[@omega.js/backend:mcp] Server running — connected to ${baseUrl}`);
  console.error(`[@omega.js/backend:mcp] Role: ${authInfo.role} | ${visibleTools.length}/${allTools.length} tools available`);

  if (consumerTools.length > 0) {
    console.error(`[@omega.js/backend:mcp] ${consumerTools.length} consumer tool(s) loaded`);
  }
}

// Allow direct execution or require
if (require.main === module) {
  startServer().catch((error) => {
    console.error('[@omega.js/backend:mcp] Fatal error:', error);
    process.exit(1);
  });
}

module.exports = { startServer };
