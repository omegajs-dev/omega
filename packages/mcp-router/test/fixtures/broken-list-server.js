#!/usr/bin/env node
/**
 * An upstream for refresh/cleanup.test.js that completes the MCP handshake and
 * then FAILS the tools/list read (hang-server.js never handshakes at all;
 * stall-list-server.js never answers the read).
 *
 * This process stays alive after the error, so a refresh that does not close
 * its transport leaves the child running.
 *
 * Extra argv is accepted and ignored: the test passes a unique tag argument as
 * its pgrep handle for child-liveness checks.
 */

const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

const server = new Server({ name: 'broken-list-server', version: '1.0.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => {
  throw new Error('tools/list is unavailable');
});

server.connect(new StdioServerTransport());
