/**
 * Paths tests: the two-layer rule (bundled defaults are READ-ONLY inside the
 * package; the `<omega home>/mcp-router/` overlay is the only writable side), the
 * omega home that moves it, and the user's two settings that move each part. All
 * are read at CALL time, never captured at require time: one set after the module
 * loads must still win.
 */

const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, run, describeRun, machineEnv } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  PACKAGE_ROOT,
  BUNDLED_SERVERS_DIR,
  overlayRoot,
  overlayServersDir,
  envFile,
} = require('../../src/lib/paths.js');

const DOOR = require.resolve('@omega.js/devkit/test');
const CLI = path.join(__dirname, '..', '..', 'src', 'cli.js');
const ECHO_SERVER = path.join(__dirname, '..', 'fixtures', 'echo-server.js');

// The names that move the overlay, every one of them cleared.
const MOVERS = ['OMEGA_HOME', 'MCP_ROUTER_SERVERS_DIR', 'MCP_ROUTER_ENV_FILE'];

describe('paths', () => {
  test('PACKAGE_ROOT is the package itself: its package.json is the router', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));

    assert.strictEqual(manifest.name, '@omega.js/mcp-router');
  });

  test('the bundled servers dir ships inside the package and the overlay never does', () => {
    assert.strictEqual(BUNDLED_SERVERS_DIR, path.join(PACKAGE_ROOT, 'servers'));
    assert.strictEqual(fs.existsSync(BUNDLED_SERVERS_DIR), true);

    assert.strictEqual(overlayRoot({ env: ownEnv(MOVERS) }).startsWith(PACKAGE_ROOT), false);
  });

  test('with no omega home set, the servers folder and the .env sit under ~/.omega/mcp-router', () => {
    const env = ownEnv(MOVERS);
    assert.strictEqual(overlayRoot({ env }), path.join(os.homedir(), '.omega', 'mcp-router'));
    assert.strictEqual(overlayServersDir({ env }), path.join(os.homedir(), '.omega', 'mcp-router', 'servers'));
    assert.strictEqual(envFile({ env }), path.join(os.homedir(), '.omega', 'mcp-router', '.env'));
  });

  test('with OMEGA_HOME set, the servers folder and the .env sit under it', () => {
    const home = mkTmp('mcp-router-home-');
    const env = ownEnv({ OMEGA_HOME: home, MCP_ROUTER_SERVERS_DIR: undefined, MCP_ROUTER_ENV_FILE: undefined });
    assert.strictEqual(overlayRoot({ env }), path.join(home, 'mcp-router'));
    assert.strictEqual(overlayServersDir({ env }), path.join(home, 'mcp-router', 'servers'));
    assert.strictEqual(envFile({ env }), path.join(home, 'mcp-router', '.env'));
  });

  test('each setting overrides its own path and nothing else, over OMEGA_HOME too', () => {
    const home = mkTmp('mcp-router-home-');
    const named = mkTmp('mcp-router-named-');
    const serversNamed = ownEnv({ OMEGA_HOME: home, MCP_ROUTER_SERVERS_DIR: path.join(named, 'servers'), MCP_ROUTER_ENV_FILE: undefined });
    assert.strictEqual(overlayServersDir({ env: serversNamed }), path.join(named, 'servers'));
    assert.strictEqual(envFile({ env: serversNamed }), path.join(home, 'mcp-router', '.env'));

    const fileNamed = ownEnv({ OMEGA_HOME: home, MCP_ROUTER_SERVERS_DIR: undefined, MCP_ROUTER_ENV_FILE: path.join(named, '.env') });
    assert.strictEqual(overlayServersDir({ env: fileNamed }), path.join(home, 'mcp-router', 'servers'));
    assert.strictEqual(envFile({ env: fileNamed }), path.join(named, '.env'));
  });

  test('settings are read per call, so a change mid-process takes effect', () => {
    const named = mkTmp('mcp-router-named-');
    const env = ownEnv({ MCP_ROUTER_SERVERS_DIR: path.join(named, 'first') });
    assert.strictEqual(overlayServersDir({ env }), path.join(named, 'first'));

    env.MCP_ROUTER_SERVERS_DIR = path.join(named, 'second');
    assert.strictEqual(overlayServersDir({ env }), path.join(named, 'second'));

    const home = mkTmp('mcp-router-home-');
    const moved = ownEnv(MOVERS);
    moved.OMEGA_HOME = home;
    assert.strictEqual(overlayServersDir({ env: moved }), path.join(home, 'mcp-router', 'servers'));
  });

  // A child whose HOME is the case's own empty folder, as a suite on a developer's machine.
  test('a router suite that names no folder adds a server without writing anything under HOME', () => {
    const home = mkTmp('mcp-router-machine-');
    const report = path.join(mkTmp('mcp-router-report-'), 'seen.json');
    const script = `
      require(${JSON.stringify(DOOR)});
      const fs = require('node:fs');
      const path = require('node:path');
      const { run } = require(${JSON.stringify(CLI)});
      const lines = [];
      run(['add', 'echo', 'node', ${JSON.stringify(ECHO_SERVER)}], { out: (line) => lines.push(line), err: (line) => lines.push(line) }).then((code) => {
        const written = path.join(process.env.OMEGA_HOME, 'mcp-router', 'servers', 'echo', 'config.json');
        fs.writeFileSync(process.argv[1], JSON.stringify({ code, lines, written: fs.existsSync(written) }));
      });
    `;
    const env = machineEnv(home, {}, (key) => key.startsWith('MCP_ROUTER_'));

    const result = run(process.execPath, ['-e', script, report], { env });

    assert.strictEqual(result.status, 0, describeRun(result));
    const seen = JSON.parse(fs.readFileSync(report, 'utf8'));
    assert.deepStrictEqual({ code: seen.code, written: seen.written }, { code: 0, written: true }, seen.lines.join('\n'));
    assert.deepStrictEqual(fs.readdirSync(home, { recursive: true }), [], 'nothing was written under HOME');
  });
});
