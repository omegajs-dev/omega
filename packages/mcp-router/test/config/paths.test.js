/**
 * Paths tests — the two-layer rule (bundled defaults are READ-ONLY inside the
 * package; the `~/.omega/mcp-router/` overlay is the only writable side) and
 * the user's two settings that move it. Both are read at CALL time, never
 * captured at require time: one set after the module loads must still win.
 */

const assert = require('node:assert/strict');
const { describe, test, ownEnv } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  PACKAGE_ROOT,
  BUNDLED_SERVERS_DIR,
  OVERLAY_ROOT,
  overlayServersDir,
  envFile,
} = require('../../src/lib/paths.js');

describe('paths', () => {
  test('PACKAGE_ROOT is the package itself — its package.json is the router', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));

    assert.strictEqual(manifest.name, '@omega.js/mcp-router');
  });

  test('the bundled servers dir ships inside the package and the overlay never does', () => {
    assert.strictEqual(BUNDLED_SERVERS_DIR, path.join(PACKAGE_ROOT, 'servers'));
    assert.strictEqual(fs.existsSync(BUNDLED_SERVERS_DIR), true);

    assert.strictEqual(OVERLAY_ROOT, path.join(os.homedir(), '.omega', 'mcp-router'));
    assert.strictEqual(OVERLAY_ROOT.startsWith(PACKAGE_ROOT), false);
  });

  test('unset settings fall back to the overlay layout', () => {
    const env = ownEnv(['MCP_ROUTER_SERVERS_DIR', 'MCP_ROUTER_ENV_FILE']);
    assert.strictEqual(overlayServersDir({ env }), path.join(os.homedir(), '.omega', 'mcp-router', 'servers'));
    assert.strictEqual(envFile({ env }), path.join(os.homedir(), '.omega', 'mcp-router', '.env'));
  });

  test('each setting overrides its own path and nothing else', () => {
    const serversNamed = ownEnv({ MCP_ROUTER_SERVERS_DIR: '/tmp/mcp-router-test/servers', MCP_ROUTER_ENV_FILE: undefined });
    assert.strictEqual(overlayServersDir({ env: serversNamed }), '/tmp/mcp-router-test/servers');
    assert.strictEqual(envFile({ env: serversNamed }), path.join(os.homedir(), '.omega', 'mcp-router', '.env'));

    const fileNamed = ownEnv({ MCP_ROUTER_SERVERS_DIR: undefined, MCP_ROUTER_ENV_FILE: '/tmp/mcp-router-test/.env' });
    assert.strictEqual(overlayServersDir({ env: fileNamed }), path.join(os.homedir(), '.omega', 'mcp-router', 'servers'));
    assert.strictEqual(envFile({ env: fileNamed }), '/tmp/mcp-router-test/.env');
  });

  test('settings are read per call, so a change mid-process takes effect', () => {
    const env = ownEnv({ MCP_ROUTER_SERVERS_DIR: '/tmp/mcp-router-first' });
    assert.strictEqual(overlayServersDir({ env }), '/tmp/mcp-router-first');

    env.MCP_ROUTER_SERVERS_DIR = '/tmp/mcp-router-second';
    assert.strictEqual(overlayServersDir({ env }), '/tmp/mcp-router-second');
  });
});
