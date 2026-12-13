/**
 * The spawn timeout: a real router process, driven by the real MCP client,
 * against an upstream whose child NEVER completes the handshake.
 *
 * Without the timeout that child leaves `spawning` pending forever: the first
 * call hangs and every later call awaits the same dead promise, so the upstream
 * is unusable for the rest of the session. The proof is two calls: each one
 * fails AT the timeout, and each one started its own child.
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

const { writeOverlay } = require('../lib/helpers.js');

const HANG_SERVER = path.join(__dirname, '..', 'fixtures', 'hang-server.js');
const ROUTER = path.join(__dirname, '..', '..', 'src', 'router.js');

const TIMEOUT_MS = 1200;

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

describe('spawn-timeout', () => {
  before(async () => {
    const root = mkTmp('mcp-router-timeout-');
    const overlayDir = path.join(root, 'servers');
    markerFile = path.join(root, 'starts.log');

    writeOverlay(overlayDir, {
      'fixture-hang': {
        enabled: true,
        command: 'node',
        args: [HANG_SERVER],
        env: { HANG_MARKER: markerFile },
        tools: [{ name: 'ping', description: 'Never answered.', inputSchema: schema }],
      },
    });

    client = new Client({ name: 'router-timeout-e2e', version: '1.0.0' }, { capabilities: {} });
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

  test('a child that never finishes the handshake fails at the timeout', async () => {
    const result = await callTool('fixture-hang__ping', {});

    assert.strictEqual(result.isError, true);
    assert.match(result.text, /Upstream "fixture-hang" failed: handshake did not finish within 1200ms/);
    assert.ok(result.elapsed >= TIMEOUT_MS, `waited ${result.elapsed}ms, expected at least the timeout`);
    // Generous, but far below the SDK's own 60s request timeout: what answered
    // here was the router's timeout, not the client giving up.
    assert.ok(result.elapsed < 15000, `waited ${result.elapsed}ms, expected the timeout to answer`);
    assert.strictEqual(starts(), 1, 'one child was started');
  });

  test('the failure is recorded and the next call spawns a fresh child', async () => {
    const rows = JSON.parse((await callTool('router__list_upstreams', {})).text);
    const row = rows.find((entry) => entry.name === 'fixture-hang');
    assert.match(row.last_error, /handshake did not finish within 1200ms/);
    assert.strictEqual(row.spawned, false, 'no client is pinned to the dead child');

    const result = await callTool('fixture-hang__ping', {});

    // The wedge was a pending promise every later call awaited: this call would
    // never have reached a child at all, let alone a new one.
    assert.strictEqual(starts(), 2, 'the second call started its own child');
    assert.strictEqual(result.isError, true);
    assert.match(result.text, /handshake did not finish within 1200ms/);
    assert.ok(result.elapsed >= TIMEOUT_MS && result.elapsed < 15000, `waited ${result.elapsed}ms`);
  });
});
