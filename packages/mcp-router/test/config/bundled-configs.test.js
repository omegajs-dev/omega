/**
 * Bundled-config sanity — these four files are the product for a fresh
 * install, they ship in the tarball, and nothing else parses them before a
 * user's first session. A personal path or an empty tools cache in one of
 * them is a shipped defect, so it fails here.
 */

const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { BUNDLED_SERVERS_DIR } = require('../../src/lib/paths.js');
const registry = require('../../src/lib/registry.js');
const { BUNDLED_ONLY } = require('../lib/helpers.js');

const EXPECTED = ['chrome-devtools', 'chrome-devtools-electron', 'chrome-devtools-extension', 'omega-extension'];

describe('bundled-configs', () => {
  test('the package ships exactly the four default upstreams', () => {
    assert.deepStrictEqual(fs.readdirSync(BUNDLED_SERVERS_DIR).sort(), EXPECTED);
    assert.deepStrictEqual(Object.keys(registry.loadUpstreams(BUNDLED_ONLY)).sort(), EXPECTED);
  });

  for (const name of EXPECTED) {
    test(`${name} parses, is enabled, and carries a command and a tools cache`, () => {
      const raw = fs.readFileSync(path.join(BUNDLED_SERVERS_DIR, name, 'config.json'), 'utf8');
      assert.doesNotThrow(() => JSON.parse(raw));
      assert.strictEqual(raw.includes('/Users/'), false, 'a bundled config must carry no personal path');

      const upstream = registry.loadUpstream(name, BUNDLED_ONLY);
      assert.strictEqual(upstream.enabled_on_disk, true);
      assert.ok(upstream.command, 'no command');
      assert.ok(upstream.args.length > 0, 'no args');
      assert.ok(upstream.tools.length > 0, 'empty tools cache');
      for (const tool of upstream.tools) {
        assert.ok(tool.name && tool.inputSchema, `tool ${tool.name} has no schema`);
      }
    });
  }

  test('the electron upstream carries its port default as a placeholder the router resolves', () => {
    const upstream = registry.loadUpstream('chrome-devtools-electron', BUNDLED_ONLY);
    assert.strictEqual(upstream.command, 'npx');
    const browserUrl = upstream.args.find((arg) => arg.startsWith('--browserUrl='));
    assert.strictEqual(browserUrl, '--browserUrl=http://127.0.0.1:${OMEGA_CDP_PORT:-9222}');
    assert.strictEqual(upstream.args.join(' ').includes('EM_CDP_PORT'), false, 'the legacy port fallback is gone');
  });

  test('no bundled upstream launches through a shell', () => {
    // A shell command bypasses resolveBin entirely and
    // hands the child's argv to a word-splitter nobody audits.
    for (const name of EXPECTED) {
      const upstream = registry.loadUpstream(name, BUNDLED_ONLY);
      assert.strictEqual(['sh', 'bash', 'zsh', 'cmd', 'cmd.exe', 'powershell'].includes(upstream.command), false, `${name} launches through a shell`);
    }
  });

  test('the launcher upstreams point at scripts this package ships, via the reserved placeholder', () => {
    const { resolveSpawn } = require('../../src/lib/env.js');
    // A .env of the case's own, absent, so it never opens the machine's real one.
    const env = ownEnv({ MCP_ROUTER_ENV_FILE: path.join(mkTmp('mcp-router-bundled-'), '.env') });
    for (const [name, script] of [['chrome-devtools-extension', 'launch-cft.js'], ['omega-extension', 'launch-omega-extension.js']]) {
      const upstream = registry.loadUpstream(name, BUNDLED_ONLY);
      assert.strictEqual(upstream.command, 'node');
      // Root-relative through the placeholder, inside a folder `files` publishes.
      const [root, folder, file] = upstream.args[0].split('/');
      assert.deepStrictEqual([root, file], ['${MCP_ROUTER_ROOT}', script]);
      assert.ok(require('../../package.json').files.includes(`${folder}/`), `${script} lives in ${folder}/, which never publishes`);
      assert.strictEqual(fs.existsSync(resolveSpawn(upstream, {}, { env }).args[0]), true, `${script} is not on disk`);
    }
  });

  test('the extension upstream is on-demand; the others load automatically', () => {
    assert.strictEqual(registry.loadUpstream('chrome-devtools-extension', BUNDLED_ONLY).default, 'on-demand');
    for (const name of ['chrome-devtools', 'chrome-devtools-electron', 'omega-extension']) {
      assert.strictEqual(registry.loadUpstream(name, BUNDLED_ONLY).default, 'auto');
    }
  });
});
