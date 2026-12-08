/**
 * Killing the whole tree, not just the pid the router holds: an upstream's
 * process is often a wrapper (`npx` starts npm, which starts the server, which
 * starts a browser), and ending only it reparents everything below it.
 *
 * The check before a force: a captured id is the same process only while the
 * live table shows it with the same command. Then the lane end to end at each
 * depth: a fixture upstream whose grandchild has to be gone once
 * `router__disable_upstream` has answered, and a two-deep one whose MIDDLE
 * level dies with the root, leaving a leaf only a whole-tree capture named.
 */

const assert = require('node:assert/strict');
const { describe, test, before, after, waitTimedOut, SPAWN_DEADLINE } = require('@omega.js/devkit/test');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const { readProcessTable } = require('@omega.js/devkit/process-tree');
const registry = require('../src/lib/registry.js');
const { captureTree, sameProcess } = require('../src/lib/kill-tree.js');

const TREE_SERVER = path.join(__dirname, 'fixtures', 'tree-server.js');
const DEEP_TREE_SERVER = path.join(__dirname, 'fixtures', 'deep-tree-server.js');
const ECHO_SERVER = path.join(__dirname, 'fixtures', 'echo-server.js');
const ROUTER = path.join(__dirname, '..', 'src', 'router.js');

// The router process reads the fixture overlay; this side reads the bundled
// layer alone, so a real user overlay cannot colour the expectations.
const BUNDLED_ONLY = { overlayDir: path.join(os.tmpdir(), 'mcp-router-no-such-overlay') };

// The router's 2s grace plus a margin. It must stay well under the 30s after
// which the fixtures exit on their own, or a broken force would still pass.
const GRACE_WINDOW = 5000;

const schema = { type: 'object', properties: {} };

let client;
let markerFile;
let deepMarker;
let execMarker;

const callTool = async (name, args) => {
  const result = await client.callTool({ name, arguments: args });
  return {
    text: result.content.map((part) => part.text).join(''),
    isError: result.isError === true,
  };
};

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// A real shell with one child it reports itself, both ended once the case is done.
const shellWithChild = async (t) => {
  const root = spawn('sh', ['-c', 'sleep 30 & echo $!; wait'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  root.stdout.on('data', (chunk) => { out += chunk; });
  t.after(() => {
    for (const pid of [Number(out.trim()), root.pid].filter((pid) => pid > 0)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (e) {
        if (e.code !== 'ESRCH') throw e;
      }
    }
  });
  await t.waitFor(() => assert.ok(Number(out.trim()) > 0, 'the shell never reported its child'), { timeout: SPAWN_DEADLINE });
  return { root, child: Number(out.trim()) };
};

describe('kill-tree', () => {
  before(async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-router-tree-'));
    const overlayDir = path.join(root, 'servers');
    markerFile = path.join(root, 'pids.json');
    deepMarker = path.join(root, 'deep.json');
    execMarker = path.join(root, 'exec.pid');

    const entries = {
      // Every bundled default off, by the one-key overlay the layering promises.
      ...Object.fromEntries(Object.keys(registry.loadUpstreams(BUNDLED_ONLY)).map((name) => [name, { enabled: false }])),
      'fixture-tree': {
        enabled: true,
        command: 'node',
        args: [TREE_SERVER],
        env: { TREE_MARKER: markerFile },
        tools: [{ name: 'ping', description: 'Answer with pong.', inputSchema: schema }],
      },
      'fixture-deep': {
        enabled: true,
        command: 'node',
        args: [DEEP_TREE_SERVER],
        env: { DEEP_MARKER: deepMarker },
        tools: [{ name: 'ping', description: 'Answer with pong.', inputSchema: schema }],
      },
      // A child that becomes another program once the root is gone: same id, another command.
      'fixture-exec': {
        enabled: true,
        command: 'sh',
        args: ['-c', `( while kill -0 $$ 2>/dev/null; do sleep 0.1; done; exec sleep 30 ) </dev/null >/dev/null 2>&1 & echo $! > "$EXEC_MARKER"; exec "${process.execPath}" "${ECHO_SERVER}"`],
        env: { EXEC_MARKER: execMarker },
        tools: [{ name: 'ping', description: 'Answer with pong.', inputSchema: schema }],
      },
    };
    for (const [name, config] of Object.entries(entries)) {
      fs.mkdirSync(path.join(overlayDir, name), { recursive: true });
      fs.writeFileSync(path.join(overlayDir, name, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
    }

    client = new Client({ name: 'router-tree-e2e', version: '1.0.0' }, { capabilities: {} });
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [ROUTER],
      env: { ...process.env, MCP_ROUTER_SERVERS_DIR: overlayDir },
      stderr: 'ignore',
    }));
  });
  after(async () => {
    await client.close();
  });

  test('sameProcess is true for a captured id the live table still shows with the same command', async (t) => {
    const { root, child } = await shellWithChild(t);

    const captured = captureTree(root.pid).find((row) => row.pid === child);
    assert.ok(captured, `the capture never named the shell's child ${child}`);

    assert.strictEqual(sameProcess(captured, readProcessTable()), true);
  });

  test('sameProcess is false for a captured id the live table no longer shows, or shows with another command', async (t) => {
    const { root, child } = await shellWithChild(t);

    const captured = captureTree(root.pid).find((row) => row.pid === child);
    assert.ok(captured, `the capture never named the shell's child ${child}`);

    // The id handed to another program, while the captured one still runs under it.
    assert.strictEqual(sameProcess({ ...captured, command: 'other-program --serve' }, readProcessTable()), false, 'another command');

    process.kill(child, 'SIGKILL');
    await t.waitFor(() => assert.ok(!alive(child), `the child ${child} never went`), { timeout: SPAWN_DEADLINE });
    assert.strictEqual(sameProcess(captured, readProcessTable()), false, 'an absent id');
  });

  test('an upstream grandchild does not outlive router__disable_upstream', async (t) => {
    const result = await callTool('fixture-tree__ping', {});
    assert.strictEqual(result.isError, false, result.text);

    const pids = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    assert.ok(alive(pids.server), 'the upstream child is running');
    assert.ok(alive(pids.grandchild), 'the grandchild it started is running');

    const disabled = await callTool('router__disable_upstream', { name: 'fixture-tree' });
    assert.strictEqual(disabled.isError, false, disabled.text);

    // The root goes on close(); the grandchild it orphaned is what the grace
    // fallback exists for, so the window covers that grace plus a margin.
    await t.waitFor(() => assert.ok(!alive(pids.server), `the upstream child ${pids.server} is still alive`), { timeout: GRACE_WINDOW });
    await t.waitFor(() => assert.ok(!alive(pids.grandchild), `the grandchild ${pids.grandchild} is still alive`), { timeout: GRACE_WINDOW });
  });

  test('a whole tree goes with a disabled upstream, not just its top level', async (t) => {
    const result = await callTool('fixture-deep__ping', {});
    assert.strictEqual(result.isError, false, result.text);

    // The middle level writes the marker once it has started the leaf.
    await t.waitFor(() => assert.ok(fs.existsSync(deepMarker), 'the fixture never reported its tree'), { timeout: SPAWN_DEADLINE });
    const deep = JSON.parse(fs.readFileSync(deepMarker, 'utf8'));
    assert.ok(alive(deep.mid) && alive(deep.leaf), 'both levels under the child are running');

    const disabled = await callTool('router__disable_upstream', { name: 'fixture-deep' });
    assert.strictEqual(disabled.isError, false, disabled.text);

    // The middle dies with the root, so at grace time the leaf is an orphan two
    // levels from anything the router can walk to: only a capture of the whole
    // tree, taken before the close, still names it.
    await t.waitFor(() => assert.ok(!alive(deep.leaf), `the leaf ${deep.leaf} is still alive`), { timeout: GRACE_WINDOW });
  });

  test('a captured id whose live row shows another command is never forced', async (t) => {
    const result = await callTool('fixture-exec__ping', {});
    assert.strictEqual(result.isError, false, result.text);

    const watcher = Number(fs.readFileSync(execMarker, 'utf8').trim());
    t.after(() => {
      try {
        process.kill(watcher, 'SIGKILL');
      } catch (e) {
        if (e.code !== 'ESRCH') throw e;
      }
    });

    const disabled = await callTool('router__disable_upstream', { name: 'fixture-exec' });
    assert.strictEqual(disabled.isError, false, disabled.text);

    await t.waitFor(() => assert.ok(readProcessTable().some((row) => row.pid === watcher && row.command === 'sleep 30'), `the watcher ${watcher} never became another program`), { timeout: SPAWN_DEADLINE });

    // The 2s grace starts once close() returns, which the answer above waited for.
    await assert.rejects(t.waitFor(() => assert.ok(!alive(watcher)), { interval: 1, timeout: 3000 }), waitTimedOut, `the router forced ${watcher}, a captured id now running another command`);
  });
});
