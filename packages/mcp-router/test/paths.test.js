/**
 * Paths tests — the two-layer rule (bundled defaults are READ-ONLY inside the
 * package; the `~/.omega/mcp-router/` overlay is the only writable side) and
 * the two env seams tests and power users steer with. Both seams are read at
 * CALL time, never captured at require time — a test that sets one after the
 * module loads must still win.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  PACKAGE_ROOT,
  BUNDLED_SERVERS_DIR,
  OVERLAY_ROOT,
  overlayServersDir,
  envFile,
} = require('../src/lib/paths.js');
const { withEnv } = require('@omega.js/devkit/test/with-env');

describe('paths', () => {
  test('PACKAGE_ROOT is the package itself — its package.json is the router', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));

    expect(manifest.name).toBe('@omega.js/mcp-router');
  });

  test('the bundled servers dir ships inside the package and the overlay never does', () => {
    expect(BUNDLED_SERVERS_DIR).toBe(path.join(PACKAGE_ROOT, 'servers'));
    expect(fs.existsSync(BUNDLED_SERVERS_DIR)).toBe(true);

    expect(OVERLAY_ROOT).toBe(path.join(os.homedir(), '.omega', 'mcp-router'));
    expect(OVERLAY_ROOT.startsWith(PACKAGE_ROOT)).toBe(false);
  });

  test('unset seams fall back to the overlay layout', () => {
    withEnv({ MCP_ROUTER_SERVERS_DIR: undefined, MCP_ROUTER_ENV_FILE: undefined }, () => {
      expect(overlayServersDir()).toBe(path.join(os.homedir(), '.omega', 'mcp-router', 'servers'));
      expect(envFile()).toBe(path.join(os.homedir(), '.omega', 'mcp-router', '.env'));
    });
  });

  test('each seam overrides its own path and nothing else', () => {
    withEnv({ MCP_ROUTER_SERVERS_DIR: '/tmp/mcp-router-test/servers', MCP_ROUTER_ENV_FILE: undefined }, () => {
      expect(overlayServersDir()).toBe('/tmp/mcp-router-test/servers');
      expect(envFile()).toBe(path.join(os.homedir(), '.omega', 'mcp-router', '.env'));
    });

    withEnv({ MCP_ROUTER_SERVERS_DIR: undefined, MCP_ROUTER_ENV_FILE: '/tmp/mcp-router-test/.env' }, () => {
      expect(overlayServersDir()).toBe(path.join(os.homedir(), '.omega', 'mcp-router', 'servers'));
      expect(envFile()).toBe('/tmp/mcp-router-test/.env');
    });
  });

  test('seams are read per call, so a change mid-process takes effect', () => {
    withEnv({ MCP_ROUTER_SERVERS_DIR: '/tmp/mcp-router-first' }, () => {
      expect(overlayServersDir()).toBe('/tmp/mcp-router-first');

      process.env.MCP_ROUTER_SERVERS_DIR = '/tmp/mcp-router-second';
      expect(overlayServersDir()).toBe('/tmp/mcp-router-second');
    });
  });
});
