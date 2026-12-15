/**
 * Connecting to an upstream child, under the router's spawn budget.
 *
 * Two surfaces refresh a schema (the router's `router__refresh_upstream` and
 * `omega-mcp refresh`), and both do the same thing: spawn the upstream once,
 * read its tool list, close it. They ran as two copies of that sequence and the
 * copies drifted (the cleanup, then the read budget, landed on the router side
 * only), so the sequence lives here ONCE and both callers import it.
 *
 * The connect timeout is shared wider still: the router's lazy cold spawn
 * connects through the same helper, on the same budget.
 */

// How long a connect gets to finish the MCP handshake, and a refresh its
// tools/list read. Unbounded, a child that never answers initialize would leave
// the router's `spawning` promise pending, and every later call would await it.
// MCP_ROUTER_SPAWN_TIMEOUT_MS is the user's setting for it (README).
const SPAWN_TIMEOUT_MS = Number(process.env.MCP_ROUTER_SPAWN_TIMEOUT_MS) || 30000;

/**
 * Connect a client over its transport, bounded by SPAWN_TIMEOUT_MS.
 *
 * On ANY rejection the transport is closed, or a stuck handshake would leave its
 * child running for the rest of the session. Promise.race already handles the
 * abandoned connect's rejection: the catch on `connected` only documents it.
 *
 * @param {object} client - Proxy client to connect
 * @param {object} transport - Transport whose child is terminated on failure
 * @returns {Promise<void>} Resolves once the handshake lands
 * @throws {Error} When the handshake does not finish within SPAWN_TIMEOUT_MS
 */
const connectWithTimeout = async (client, transport) => {
  const connected = client.connect(transport);
  connected.catch(() => {});

  let timer;
  try {
    await Promise.race([
      connected,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`handshake did not finish within ${SPAWN_TIMEOUT_MS}ms`)),
          SPAWN_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (err) {
    await transport.close().catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Spawn an upstream once, read its tool list on the router's own budget (the SDK's
 * default is 60s), and close it.
 *
 * The SDK is required HERE rather than at module load so the CLI commands that
 * never reach this path (list, help) still work when node_modules is missing.
 *
 * @param {{command: string, args: string[], env: object}} spawn - Resolved spawn shape for the child
 * @returns {Promise<object[]>} The upstream's tool descriptors
 * @throws {Error} Whatever the connect or the read rejected with
 */
const listToolsOnce = async (spawn) => {
  const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

  const transport = new StdioClientTransport({
    command: spawn.command,
    args: spawn.args,
    env: spawn.env,
    stderr: 'inherit',
  });
  const client = new Client({ name: 'mcp-router-refresh', version: '1.0.0' }, { capabilities: {} });

  await connectWithTimeout(client, transport);

  let result;
  try {
    result = await client.listTools(undefined, { timeout: SPAWN_TIMEOUT_MS });
  } catch (err) {
    // Nothing else would: the success path alone closes through the client.
    await transport.close().catch(() => {});
    throw err;
  }
  await client.close();
  return result.tools;
};

module.exports = { SPAWN_TIMEOUT_MS, connectWithTimeout, listToolsOnce };
