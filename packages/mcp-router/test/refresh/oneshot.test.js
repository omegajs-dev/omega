/**
 * The shared one-shot: the sequence `router__refresh_upstream` and
 * `omega-mcp refresh` both run to read an upstream's tool list once.
 *
 * Each case drives it alone, over the real SDK client, against one real
 * fixture child; the router's own refreshes are connect-timeout, cleanup and
 * read-timeout beside this file.
 *
 * The budget is shrunk for this file's whole process, BEFORE the module is
 * required (the constant is read at load), which also proves the setting
 * reaches this helper, and so both of its callers.
 */

const assert = require('node:assert/strict');
const { describe, test, applyEnv, ownEnv } = require('@omega.js/devkit/test');
const path = require('node:path');

const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const { liveChildren } = require('../lib/helpers.js');

// Long enough for a fixture that loads the SDK on a busy machine, since a healthy read runs on it too
const BUDGET_MS = 5000;
applyEnv({ MCP_ROUTER_SPAWN_TIMEOUT_MS: String(BUDGET_MS) });

const { SPAWN_TIMEOUT_MS, connectWithTimeout, listToolsOnce } = require('../../src/lib/oneshot.js');

/**
 * One fixture server as the spawn shape the helper takes, with a tag of its
 * own in its argv, the `pgrep` handle that says whether the child is still there.
 * A child a failing case leaves behind ends with the case.
 * @param {object} t - The case
 * @param {string} fixture - A file of test/fixtures
 * @returns {{spawn: object, tag: string}}
 */
function upstream(t, fixture) {
  const tag = `omega-oneshot-${path.basename(fixture, '.js')}-${process.pid}-${Date.now()}`;
  t.after(() => liveChildren(tag).forEach((pid) => process.kill(Number(pid), 'SIGKILL')));
  return { tag, spawn: { command: process.execPath, args: [path.join(__dirname, '..', 'fixtures', fixture), tag], env: ownEnv() } };
}

describe('oneshot', () => {
  test('the env setting is the budget this helper runs on', () => {
    assert.strictEqual(SPAWN_TIMEOUT_MS, BUDGET_MS);
  });

  test('a successful read returns the tools and leaves no child', async (t) => {
    const { spawn, tag } = upstream(t, 'echo-server.js');

    assert.deepStrictEqual((await listToolsOnce(spawn)).map((tool) => tool.name), ['echo', 'ping']);
    assert.deepStrictEqual(liveChildren(tag), [], 'the one-shot child is gone');
  });

  test('a command that does not exist is rethrown as the spawn failed', async () => {
    await assert.rejects(listToolsOnce({ command: path.join(__dirname, 'no-such-program'), args: [], env: ownEnv() }), { code: 'ENOENT' });
  });

  test('a child that never handshakes fails at the timeout, and is gone', async (t) => {
    const { spawn, tag } = upstream(t, 'hang-server.js');

    await assert.rejects(listToolsOnce(spawn), { message: `handshake did not finish within ${BUDGET_MS}ms` });
    // Nothing else would terminate the child the transport already started.
    assert.deepStrictEqual(liveChildren(tag), [], 'the stuck child was terminated');
  });

  test('a failed read is rethrown, and its child is gone', async (t) => {
    const { spawn, tag } = upstream(t, 'broken-list-server.js');

    await assert.rejects(listToolsOnce(spawn), { message: /tools\/list is unavailable/ });
    // The connect timeout is done with the transport by then, so this path owns the cleanup.
    assert.deepStrictEqual(liveChildren(tag), [], 'the child was terminated');
  });

  test('a stalled read fails on the router budget, and its child is gone', async (t) => {
    const { spawn, tag } = upstream(t, 'stall-list-server.js');

    // The SDK names the limit a request ran on: its own default would read 60000 here.
    await assert.rejects(listToolsOnce(spawn), { message: /Request timed out/, data: { timeout: BUDGET_MS } });
    assert.deepStrictEqual(liveChildren(tag), [], 'the stalled child was terminated');
  });

  test('connectWithTimeout leaves a connected child running, its client ready to call', async (t) => {
    const { spawn, tag } = upstream(t, 'echo-server.js');
    const transport = new StdioClientTransport({ ...spawn, stderr: 'ignore' });
    const client = new Client({ name: 'oneshot-test', version: '1.0.0' }, { capabilities: {} });

    try {
      await connectWithTimeout(client, transport);
      assert.deepStrictEqual(liveChildren(tag), [String(transport.pid)]);
      assert.strictEqual((await client.callTool({ name: 'ping', arguments: {} })).content[0].text, 'pong');
    } finally {
      await client.close();
    }
  });
});
