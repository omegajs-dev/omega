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

const { describe, test, before, after, expect, until } = require('@omega.js/devkit/test');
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

/**
 * Poll a condition until it holds, or give up.
 *
 * @param {Function} condition - Called until it answers truthy
 * @param {number} timeout - How long to keep asking, in ms
 * @returns {Promise<*>} Whatever the condition last answered
 */
const waitFor = async (condition, timeout) => {
  const deadline = Date.now() + timeout;
  let answer = await condition();
  while (!answer && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    answer = await condition();
  }
  return answer;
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
  expect(await until(() => Number(out.trim()) > 0), 'the shell never reported its child').toBe(true);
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
    expect(captured, `the capture never named the shell's child ${child}`).toBeTruthy();

    expect(sameProcess(captured, readProcessTable())).toBe(true);
  });

  test('sameProcess is false for a captured id the live table no longer shows, or shows with another command', async (t) => {
    const { root, child } = await shellWithChild(t);

    const captured = captureTree(root.pid).find((row) => row.pid === child);
    expect(captured, `the capture never named the shell's child ${child}`).toBeTruthy();

    // The id handed to another program, while the captured one still runs under it.
    expect(sameProcess({ ...captured, command: 'other-program --serve' }, readProcessTable()), 'another command').toBe(false);

    process.kill(child, 'SIGKILL');
    expect(await until(() => !alive(child)), `the child ${child} never went`).toBe(true);
    expect(sameProcess(captured, readProcessTable()), 'an absent id').toBe(false);
  });

  test('an upstream grandchild does not outlive router__disable_upstream', async () => {
    const result = await callTool('fixture-tree__ping', {});
    expect(result.isError, result.text).toBe(false);

    const pids = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    expect(alive(pids.server), 'the upstream child is running').toBeTruthy();
    expect(alive(pids.grandchild), 'the grandchild it started is running').toBeTruthy();

    const disabled = await callTool('router__disable_upstream', { name: 'fixture-tree' });
    expect(disabled.isError, disabled.text).toBe(false);

    // The root goes on close(); the grandchild it orphaned is what the grace
    // fallback exists for, so the window covers that grace plus a margin.
    expect(await waitFor(() => !alive(pids.server), 5000), `the upstream child ${pids.server} is still alive`).toBeTruthy();
    expect(await waitFor(() => !alive(pids.grandchild), 5000), `the grandchild ${pids.grandchild} is still alive`).toBeTruthy();
  });

  test('a whole tree goes with a disabled upstream, not just its top level', async () => {
    const result = await callTool('fixture-deep__ping', {});
    expect(result.isError, result.text).toBe(false);

    // The middle level writes the marker once it has started the leaf.
    const deep = await waitFor(() => (fs.existsSync(deepMarker) ? JSON.parse(fs.readFileSync(deepMarker, 'utf8')) : null), 5000);
    expect(deep, 'the fixture never reported its tree').toBeTruthy();
    expect(alive(deep.mid) && alive(deep.leaf), 'both levels under the child are running').toBeTruthy();

    const disabled = await callTool('router__disable_upstream', { name: 'fixture-deep' });
    expect(disabled.isError, disabled.text).toBe(false);

    // The middle dies with the root, so at grace time the leaf is an orphan two
    // levels from anything the router can walk to: only a capture of the whole
    // tree, taken before the close, still names it.
    expect(await waitFor(() => !alive(deep.leaf), 5000), `the leaf ${deep.leaf} is still alive`).toBeTruthy();
  });

  test('a captured id whose live row shows another command is never forced', async (t) => {
    const result = await callTool('fixture-exec__ping', {});
    expect(result.isError, result.text).toBe(false);

    const watcher = Number(fs.readFileSync(execMarker, 'utf8').trim());
    t.after(() => {
      try {
        process.kill(watcher, 'SIGKILL');
      } catch (e) {
        if (e.code !== 'ESRCH') throw e;
      }
    });

    const disabled = await callTool('router__disable_upstream', { name: 'fixture-exec' });
    expect(disabled.isError, disabled.text).toBe(false);

    const changed = await waitFor(() => readProcessTable().some((row) => row.pid === watcher && row.command === 'sleep 30'), 5000);
    expect(changed, `the watcher ${watcher} never became another program`).toBe(true);

    // The 2s grace starts once close() returns, which the answer above waited for.
    expect(await until(() => !alive(watcher), 3000), `the router forced ${watcher}, a captured id now running another command`).toBe(false);
  });
});
