/**
 * The refresh timeout: a real router process, driven by the real MCP client,
 * against an upstream whose child NEVER completes the handshake.
 *
 * router__refresh_upstream spawns its OWN one-shot child. Without the timeout
 * that call waits on the SDK's 60s request timeout, and without the failure
 * close the child it started keeps running until the router exits. The proof
 * is one refresh: it answers AT the timeout, and the child it started is gone
 * by the time it answers.
 *
 * The timeout is shrunk through its env seam (MCP_ROUTER_SPAWN_TIMEOUT_MS);
 * the shipped 30s default is untouched.
 */

const assert = require('node:assert/strict');
const { describe, test, before, after, mkTmp } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const { writeOverlay, liveChildren } = require('../lib/helpers.js');

const HANG_SERVER = path.join(__dirname, '..', 'fixtures', 'hang-server.js');
const ROUTER = path.join(__dirname, '..', '..', 'src', 'router.js');

const TIMEOUT_MS = 1200;

// An ignored extra argv on the fixture child, unique to this run: it makes
// `pgrep -f` name THIS test's children and nothing else, so the sibling
// timeout test running concurrently cannot colour the liveness check.
const TAG = `omega-refresh-connect-timeout-${process.pid}-${Date.now()}`;

const schema = { type: 'object', properties: {} };

let client;
let markerFile;

const callTool = async (name, args) => {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: args });
  return {
    text: result.content.map((part) => part.text).join(''),
    isError: result.isError === true,
    elapsed: Date.now() - started,
  };
};

const starts = () => fs.readFileSync(markerFile, 'utf8').trim().split('\n').filter(Boolean).length;

describe('refresh-connect-timeout', () => {
  before(async () => {
    const root = mkTmp('mcp-router-refresh-');
    const overlayDir = path.join(root, 'servers');
    markerFile = path.join(root, 'starts.log');

    writeOverlay(overlayDir, {
      'fixture-hang': {
        enabled: true,
        command: 'node',
        args: [HANG_SERVER, TAG],
        env: { HANG_MARKER: markerFile },
        tools: [{ name: 'ping', description: 'Never answered.', inputSchema: schema }],
      },
    });

    client = new Client({ name: 'router-refresh-e2e', version: '1.0.0' }, { capabilities: {} });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [ROUTER],
      env: {
        ...process.env,
        MCP_ROUTER_SERVERS_DIR: overlayDir,
        MCP_ROUTER_SPAWN_TIMEOUT_MS: String(TIMEOUT_MS),
      },
      stderr: 'ignore',
    }));
  });
  after(async () => {
    await client.close();
  });

  test('a refresh whose child never finishes the handshake fails at the timeout', async () => {
    const result = await callTool('router__refresh_upstream', { name: 'fixture-hang' });

    assert.strictEqual(result.isError, true);
    assert.match(result.text, /Refresh failed for "fixture-hang": handshake did not finish within 1200ms/);
    assert.ok(result.elapsed >= TIMEOUT_MS, `waited ${result.elapsed}ms, expected at least the timeout`);
    // Generous, but far below the SDK's own 60s request timeout: what answered
    // here was the router's timeout, not the client giving up.
    assert.ok(result.elapsed < 15000, `waited ${result.elapsed}ms, expected the timeout to answer`);
    assert.strictEqual(starts(), 1, 'the refresh started its own child');
  });

  test('the stuck refresh child does not outlive the call', () => {
    // The failure path closes the transport, which ends the child's stdin and
    // waits for it to go. Nothing else would ever stop it: the fixture holds
    // its own loop open, so a leaked child lives until the router exits.
    assert.deepStrictEqual(liveChildren(TAG), [], 'the one-shot child was terminated');
  });
});
