/**
 * The plugin's MCP entry. The omega Claude plugin declares exactly one
 * server, and it launches through `agent-plugins/claude/mcp-router-launch.js`,
 * a file INSIDE the plugin, so the declaration travels with the plugin
 * wherever it is fetched to. The launcher resolves this package from the
 * plugin folder first (the monorepo), then from the open project (a brand's
 * install); a copy with neither answers with an empty tool list, so a folder
 * with no brand shows no failed server. Each case runs the real launcher as a
 * child process and speaks MCP over its stdin and stdout.
 */

const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, describeRun } = require('@omega.js/devkit/test');
const { packedBrand } = require('@omega.js/devkit/test/packed-brand');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { routerEnv } = require('../lib/helpers.js');

const PLUGIN_DIR = path.join(__dirname, '..', '..', '..', '..', 'agent-plugins', 'claude');
const LAUNCHER = 'mcp-router-launch.js';
const ROUTER_BIN = '@omega.js/mcp-router/cli';

// The tool only the brand's own router lists: a router serves the defaults beside
// it, so this one, written into the installed copy, says which copy is running.
const BRAND_MARK = 'brand-mark__ping';

/** A brand root with @omega.js/mcp-router installed as npm installs it, from its own tarball, and marked. */
function brandWithRouter() {
  const brand = packedBrand(
    { 'package.json': JSON.stringify({ name: 'a-brand', devDependencies: { '@omega.js/manager': '0.0.1' } }) },
    'plugin-launch-brand-',
    [path.join(__dirname, '..', '..')]
  );
  const mark = path.join(routerOf(brand), 'servers', 'brand-mark');
  fs.mkdirSync(mark);
  fs.writeFileSync(path.join(mark, 'config.json'), JSON.stringify({
    enabled: true,
    default: 'auto',
    command: 'node',
    args: [],
    tools: [{ name: 'ping', description: 'Listed, never called.', inputSchema: { type: 'object', properties: {} } }],
  }));
  return brand;
}

const routerOf = (brand) => path.join(brand, 'node_modules', '@omega.js', 'mcp-router');

/** The names of the tools the router a launcher started lists. */
const toolsOf = async (server) => (await server.request('tools/list')).result.tools.map((tool) => tool.name);

/** The plugin as a machine fetches it from GitHub: the folder alone, with no install around it. */
function fetchedPlugin() {
  const copy = path.join(mkTmp('plugin-launch-fetched-'), 'claude');
  fs.cpSync(PLUGIN_DIR, copy, { recursive: true });
  return copy;
}

/**
 * Start a launcher the way Claude Code does, in a project, and talk MCP to it.
 * @param {string} pluginRoot - The plugin folder the launcher sits in
 * @param {string} project - The open project
 */
function launch(pluginRoot, project) {
  const child = spawn(process.execPath, [path.join(pluginRoot, LAUNCHER)], {
    cwd: project,
    env: routerEnv(mkTmp('plugin-launch-overlay-'), { CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_PROJECT_DIR: project }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  let stderr = '';
  let next = 0;
  const waiting = new Map();
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      if (waiting.has(message.id)) waiting.get(message.id)(message);
    }
  });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));

  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => reject(new Error(`no answer to ${method}; stderr: ${stderr}`)), 15000);
    waiting.set(id, (message) => { clearTimeout(timer); resolve(message); });
    send({ id, method, params });
  });

  return {
    async initialize() {
      const answer = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'plugin-launch-test', version: '1.0.0' } });
      send({ method: 'notifications/initialized' });
      return answer;
    },
    request,
    /** End its input, as a host does at session end, and resolve with its exit code. */
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
      const code = await exited;
      clearTimeout(timer);
      return code;
    },
  };
}

describe('plugin-launch', () => {
  test('the plugin declares one server, launched from inside the plugin', () => {
    const declaration = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, '.mcp.json'), 'utf8'));

    assert.deepStrictEqual(Object.keys(declaration.mcpServers), ['mcp-router']);
    assert.deepStrictEqual(declaration.mcpServers['mcp-router'].args, ['${CLAUDE_PLUGIN_ROOT}/mcp-router-launch.js']);
    assert.ok(!JSON.stringify(declaration).includes('..'), 'the declaration never reaches outside the plugin');
    assert.ok(fs.existsSync(path.join(PLUGIN_DIR, LAUNCHER)), 'the launcher it names is there');
  });

  test('the launcher resolves this package\'s bin from the plugin directory', () => {
    assert.strictEqual(require.resolve(ROUTER_BIN, { paths: [PLUGIN_DIR] }), path.join(__dirname, '..', '..', 'bin', 'mcp-router.js'));
  });

  test('the launcher in this monorepo runs the workspace router, even in a brand that installs its own', async () => {
    const server = launch(PLUGIN_DIR, brandWithRouter());
    try {
      const answer = await server.initialize();
      assert.strictEqual(answer.result.serverInfo.name, 'mcp-router');

      const tools = await toolsOf(server);
      assert.ok(tools.includes('router__list_upstreams'), 'a real router answers');
      assert.ok(!tools.includes(BRAND_MARK), 'the plugin folder wins over the open project');
    } finally {
      await server.close();
    }
  });

  test('a fetched launcher in a brand runs the brand\'s installed router', async () => {
    const server = launch(fetchedPlugin(), brandWithRouter());
    try {
      const answer = await server.initialize();
      assert.strictEqual(answer.result.serverInfo.name, 'mcp-router');
      assert.ok((await toolsOf(server)).includes(BRAND_MARK), 'the brand\'s own copy is the one running');
    } finally {
      await server.close();
    }
  });

  test('a fetched launcher with no router anywhere answers with an empty tool list and exits 0 when its input closes', async () => {
    const server = launch(fetchedPlugin(), mkTmp('plugin-launch-empty-'));

    const init = await server.initialize();
    assert.ok(init.result, `initialize is answered, not refused: ${JSON.stringify(init)}`);
    assert.ok(init.result.serverInfo && init.result.protocolVersion, 'a well-formed initialize result');

    const list = await server.request('tools/list');
    assert.deepStrictEqual(list.result, { tools: [] });

    assert.strictEqual(await server.close(), 0);
  });

  test('a resolved router with no dist/ exits 1 naming its prepare, with no stack trace', () => {
    const brand = brandWithRouter();
    const pkg = routerOf(brand);
    fs.rmSync(path.join(pkg, 'dist'), { recursive: true });
    const plugin = fetchedPlugin();
    const result = run(process.execPath, [path.join(plugin, LAUNCHER)], {
      cwd: brand,
      env: routerEnv(mkTmp('plugin-launch-overlay-'), { CLAUDE_PLUGIN_ROOT: plugin, CLAUDE_PROJECT_DIR: brand }),
      input: '',
      timeout: 15000,
    });

    assert.strictEqual(result.status, 1, `exit code: ${describeRun(result)}`);
    assert.strictEqual(result.stderr, `[@omega.js/mcp-router:launch] ${pkg} has no dist/. Run: npm run prepare --prefix ${pkg}\n`);
    assert.strictEqual(result.stdout, '', 'nothing on the MCP wire');
  });
});
