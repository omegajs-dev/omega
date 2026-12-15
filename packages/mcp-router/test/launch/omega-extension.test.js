/**
 * launch-omega-extension tests. The upstream is only as portable as this
 * launch, and there is only one thing to find: the server file this package
 * ships beside the launcher. Each launch is a real child process.
 */

const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, describeRun, freePort, ownEnv } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const { SERVER } = require('../../src/launch-omega-extension.js');
const { captureTree } = require('../../src/lib/kill-tree.js');

const SRC = path.join(__dirname, '..', '..', 'src');

// No NODE_PATH: the server has to find everything it imports from its own place
const launcherEnv = (vars) => ownEnv({ NODE_PATH: undefined, ...vars });

/**
 * This package's folder shape around a copy of the launcher, so a case picks what sits in the server's place.
 * @param {string} [server] - The server file's source; left out, the install has none
 * @returns {string} The copied launcher
 */
function stagedLauncher(server) {
  const root = mkTmp('launch-omega-extension-');
  const launcher = path.join(root, 'src', 'launch-omega-extension.js');
  fs.mkdirSync(path.join(root, 'src', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(SRC, 'launch-omega-extension.js'), launcher);
  fs.copyFileSync(path.join(SRC, 'lib', 'log.js'), path.join(root, 'src', 'lib', 'log.js'));
  if (server !== undefined) {
    const file = path.join(root, 'servers', 'omega-extension', 'index.js');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, server);
  }
  return launcher;
}

describe('launch-omega-extension', () => {
  test('the server is the file this package ships beside the launcher', () => {
    assert.match(SERVER, /mcp-router[/\\]servers[/\\]omega-extension[/\\]index\.js$/);
    assert.strictEqual(fs.existsSync(SERVER), true, 'the shipped server is not on disk');
  });

  test('the shipped server imports nothing but this package own dependencies', () => {
    // The upstream starts with no manager, no brand and no NODE_PATH, so every
    // bare import must resolve from the server itself.
    const source = fs.readFileSync(SERVER, 'utf8');
    const bare = [...source.matchAll(/require\('([^.][^']*)'\)/g)].map((match) => match[1]);
    assert.ok(bare.length > 0, 'no imports found: the scan is broken, not the server');
    for (const request of bare) {
      assert.doesNotThrow(() => require.resolve(request, { paths: [path.dirname(SERVER)] }), `${request} does not resolve for the shipped server`);
    }
  });

  test('the launcher runs the shipped server on this node, its stdio the MCP wire, and ends when it ends', async () => {
    // A port of its own: the default one may be a live session's bridge
    const env = launcherEnv({ OMEGA_EXTENSION_PORT: String(await freePort()) });
    const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(SRC, 'launch-omega-extension.js')], env, stderr: 'ignore' });
    const client = new Client({ name: 'launch-omega-extension-test', version: '1.0.0' }, { capabilities: {} });
    const ended = new Promise((resolve) => { client.onclose = resolve; });
    const serverRows = () => captureTree(transport.pid).filter((row) => row.command.includes(SERVER));

    try {
      await client.connect(transport);
      assert.strictEqual(client.getServerVersion().name, 'omega-extension', 'the shipped server answered the handshake');
      assert.ok((await client.listTools()).tools.length > 0, 'and lists its tools');
      assert.deepStrictEqual(serverRows().map((row) => row.command), [`${process.execPath} ${SERVER}`], 'on this node, the file alone');
    } finally {
      // The server outlives its input, so the case ends it, and the launcher has to follow
      for (const { pid } of serverRows()) process.kill(pid, 'SIGKILL');
    }
    await ended;
  });

  test('the launcher exits with the code its server exited with', () => {
    const result = run(process.execPath, [stagedLauncher('process.exit(7);\n')], { env: launcherEnv() });

    assert.strictEqual(result.status, 7, describeRun(result));
  });

  test('a server a signal ended reads as a failure, never a clean end', () => {
    const result = run(process.execPath, [stagedLauncher('process.kill(process.pid, \'SIGKILL\');\n')], { env: launcherEnv() });

    assert.strictEqual(result.status, 1, describeRun(result));
  });

  test('a broken install exits 1, naming the file this package ships', () => {
    const result = run(process.execPath, [stagedLauncher()], { env: launcherEnv() });

    assert.strictEqual(result.status, 1, describeRun(result));
    assert.match(result.stderr, /servers[/\\]omega-extension[/\\]index\.js is missing: @omega\.js\/mcp-router ships/);
    assert.strictEqual(result.stdout, '', 'nothing on the MCP wire');
  });
});
