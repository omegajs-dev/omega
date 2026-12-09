/**
 * Test: MCP utility functions
 * Tests resolveAuthInfo, filterToolsByRole, loadConsumerTools, buildToolMap
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, withEnv, applyEnv } = require('@omega.js/backend/test');

describe('MCP utility functions', () => {
  // --- resolveAuthInfo ---
  test('resolveAuthInfo: admin key returns admin role', async () => {
    const { resolveAuthInfo } = require('../../dist/mcp/utils.js');

    await withEnv({ OMEGA_ADMIN_KEY: 'test-admin-key' }, () => {
      const result = resolveAuthInfo('test-admin-key');

      assert.strictEqual(result.role, 'admin', 'Should be admin');
      assert.strictEqual(result.authType, 'adminKey', 'Should be adminKey type');
      assert.strictEqual(result.token, 'test-admin-key', 'Token should match');
    });
  });

  test('resolveAuthInfo: non-admin token returns user role', async () => {
    const { resolveAuthInfo } = require('../../dist/mcp/utils.js');
    const result = resolveAuthInfo('some-user-api-key');

    assert.strictEqual(result.role, 'user', 'Should be user');
    assert.strictEqual(result.authType, 'userToken', 'Should be userToken type');
  });

  test('resolveAuthInfo: empty token returns public role', async () => {
    const { resolveAuthInfo } = require('../../dist/mcp/utils.js');
    const result = resolveAuthInfo('');

    assert.strictEqual(result.role, 'public', 'Should be public');
    assert.strictEqual(result.authType, 'none', 'Should be none type');
    assert.strictEqual(result.token, '', 'Token should be empty');
  });

  test('resolveAuthInfo: null/undefined token returns public role', async () => {
    const { resolveAuthInfo } = require('../../dist/mcp/utils.js');

    assert.strictEqual(resolveAuthInfo(null).role, 'public', 'null should be public');
    assert.strictEqual(resolveAuthInfo(undefined).role, 'public', 'undefined should be public');
  });

  test('resolveAuthInfo: returns public when OMEGA_ADMIN_KEY is not set', async () => {
    const { resolveAuthInfo } = require('../../dist/mcp/utils.js');

    await withEnv({ OMEGA_ADMIN_KEY: undefined }, () => {
      const result = resolveAuthInfo('any-token');

      assert.strictEqual(result.role, 'user', 'Non-empty token with no config key should be user');
    });
  });

  test('resolveAuthInfo: the admin key check goes through safeCompare', async (t) => {
    // Swap the helper in the require cache and load a fresh utils.js against it,
    // restoring both entries so later cases keep the real modules.
    const safeComparePath = require.resolve('../../dist/omega/helpers/safe-compare.js');
    const utilsPath = require.resolve('../../dist/mcp/utils.js');
    const realSafeCompare = require(safeComparePath);
    const savedSafeCompare = require.cache[safeComparePath];
    const savedUtils = require.cache[utilsPath];
    const calls = [];

    t.after(applyEnv({ OMEGA_ADMIN_KEY: 'test-admin-key' }));

    try {
      require.cache[safeComparePath] = {
        id: safeComparePath,
        filename: safeComparePath,
        loaded: true,
        exports: (a, b) => {
          calls.push([a, b]);
          return realSafeCompare(a, b);
        },
      };
      delete require.cache[utilsPath];

      const { resolveAuthInfo } = require(utilsPath);
      const result = resolveAuthInfo('test-admin-key');

      assert.strictEqual(result.role, 'admin', 'Should still classify the admin key as admin');
      assert.deepStrictEqual(calls, [['test-admin-key', 'test-admin-key']], 'safeCompare receives the presented token and the admin key');
    } finally {
      require.cache[safeComparePath] = savedSafeCompare;
      if (savedUtils) {
        require.cache[utilsPath] = savedUtils;
      } else {
        delete require.cache[utilsPath];
      }
    }
  });

  // --- filterToolsByRole ---
  test('filterToolsByRole: admin sees all roles', async () => {
    const { filterToolsByRole } = require('../../dist/mcp/utils.js');
    const tools = [
      { name: 'a', role: 'admin' },
      { name: 'b', role: 'user' },
      { name: 'c', role: 'public' },
    ];
    const result = filterToolsByRole(tools, 'admin');

    assert.strictEqual(result.length, 3, 'Admin should see all 3');
  });

  test('filterToolsByRole: user sees user + public only', async () => {
    const { filterToolsByRole } = require('../../dist/mcp/utils.js');
    const tools = [
      { name: 'a', role: 'admin' },
      { name: 'b', role: 'user' },
      { name: 'c', role: 'public' },
    ];
    const result = filterToolsByRole(tools, 'user');

    assert.strictEqual(result.length, 2, 'User should see 2');
    assert.ok(result.some((t) => t.name === 'b'), 'Should include user tool');
    assert.ok(result.some((t) => t.name === 'c'), 'Should include public tool');
    assert.ok(!result.some((t) => t.name === 'a'), 'Should exclude admin tool');
  });

  test('filterToolsByRole: public sees public only', async () => {
    const { filterToolsByRole } = require('../../dist/mcp/utils.js');
    const tools = [
      { name: 'a', role: 'admin' },
      { name: 'b', role: 'user' },
      { name: 'c', role: 'public' },
    ];
    const result = filterToolsByRole(tools, 'public');

    assert.strictEqual(result.length, 1, 'Public should see 1');
    assert.strictEqual(result[0].name, 'c', 'Should be the public tool');
  });

  test('filterToolsByRole: tools without role default to admin', async () => {
    const { filterToolsByRole } = require('../../dist/mcp/utils.js');
    const tools = [{ name: 'no-role' }];

    assert.strictEqual(filterToolsByRole(tools, 'admin').length, 1, 'Admin should see role-less tool');
    assert.strictEqual(filterToolsByRole(tools, 'user').length, 0, 'User should not see role-less tool');
    assert.strictEqual(filterToolsByRole(tools, 'public').length, 0, 'Public should not see role-less tool');
  });

  test('filterToolsByRole: unknown role treated as public', async () => {
    const { filterToolsByRole } = require('../../dist/mcp/utils.js');
    const tools = [
      { name: 'a', role: 'admin' },
      { name: 'b', role: 'user' },
      { name: 'c', role: 'public' },
    ];
    const result = filterToolsByRole(tools, 'garbage');

    assert.strictEqual(result.length, 1, 'Unknown role should see public only');
  });

  // --- loadConsumerTools ---
  test('loadConsumerTools: returns empty array when no cwd', async () => {
    const { loadConsumerTools } = require('../../dist/mcp/utils.js');

    assert.strictEqual(loadConsumerTools(null).length, 0, 'null cwd');
    assert.strictEqual(loadConsumerTools('').length, 0, 'empty cwd');
    assert.strictEqual(loadConsumerTools(undefined).length, 0, 'undefined cwd');
  });

  test('loadConsumerTools: returns empty array for non-existent directory', async () => {
    const { loadConsumerTools } = require('../../dist/mcp/utils.js');
    const result = loadConsumerTools(path.join(mkTmp('omega-backend-mcp-'), 'does-not-exist'));

    assert.strictEqual(result.length, 0, 'Should return empty array');
  });

  test('loadConsumerTools: a route tool path without the leading slash is refused by name', async () => {
    const { loadConsumerTools } = require('../../dist/mcp/utils.js');
    const cwd = mkTmp('omega-backend-mcp-');

    fs.writeFileSync(path.join(cwd, 'mcp.js'), `export default [
          { name: 'list_notes', description: 'List notes', method: 'GET', path: 'notes' },
        ];`);

    assert.throws(() => loadConsumerTools(cwd), { message: /Consumer tool "list_notes" path "notes" must be the HTTP path as served, starting with "\/"/ }, 'the path is taken as served, so a relative one is a load-time error');
  });

  // A half-converted file: export default beside a leftover top-level require
  test('loadConsumerTools: an mcp.js that throws at load is refused by name, not answered with an empty list', async () => {
    const { loadConsumerTools } = require('../../dist/mcp/utils.js');
    const cwd = mkTmp('omega-backend-mcp-');
    const mcpPath = path.join(cwd, 'mcp.js');

    fs.writeFileSync(mcpPath, `const { join } = require('node:path');

export default [
  { name: 'list_notes', description: 'List notes', method: 'GET', path: '/notes' },
];
`);

    let thrown = null;

    try {
      loadConsumerTools(cwd);
    } catch (e) {
      thrown = e;
    }

    assert.notStrictEqual(thrown, null, 'a broken mcp.js throws instead of answering no tools');
    assert.ok(thrown.message.includes(`${mcpPath} failed to load: require is not defined`), 'the load failure names the file and its cause');
    assert.strictEqual(thrown.cause instanceof ReferenceError, true, 'the cause is kept');
  });

  // --- buildToolMap ---
  test('buildToolMap: consumer tools override built-ins with same name', async () => {
    const { buildToolMap } = require('../../dist/mcp/utils.js');
    const builtin = [{ name: 'tool_a', description: 'original' }];
    const consumer = [{ name: 'tool_a', description: 'override', _consumer: true }];

    const map = buildToolMap(builtin, consumer);
    assert.strictEqual(map.get('tool_a').description, 'override', 'Consumer should override');
    assert.strictEqual(map.get('tool_a')._consumer, true, 'Should be marked as consumer');
  });

  test('buildToolMap: merges non-overlapping tools', async () => {
    const { buildToolMap } = require('../../dist/mcp/utils.js');
    const builtin = [{ name: 'a' }, { name: 'b' }];
    const consumer = [{ name: 'c' }];

    const map = buildToolMap(builtin, consumer);
    assert.strictEqual(map.size, 3, 'Should have 3 tools total');
    assert.ok(map.has('a'), 'Should have a');
    assert.ok(map.has('b'), 'Should have b');
    assert.ok(map.has('c'), 'Should have c');
  });

  // --- Real tools verification ---
  test('every built-in tool has a role assigned', async () => {
    const tools = require('../../dist/mcp/tools.js');

    const missing = tools.filter((t) => !t.role);
    assert.strictEqual(missing.length, 0, `All tools should have roles, missing: ${missing.map((t) => t.name).join(', ')}`);
  });

  test('every built-in route tool path is the path as served, under /omega/', async () => {
    const tools = require('../../dist/mcp/tools.js');

    const stray = tools.filter((t) => !t.path.startsWith('/omega/'));
    assert.strictEqual(stray.length, 0, `Every built-in path is /omega/<route>, stray: ${stray.map((t) => `${t.name}=${t.path}`).join(', ')}`);
  });

  test('role distribution matches expected counts', async () => {
    const tools = require('../../dist/mcp/tools.js');

    const admin = tools.filter((t) => t.role === 'admin');
    const user = tools.filter((t) => t.role === 'user');
    const pub = tools.filter((t) => t.role === 'public');

    assert.strictEqual(admin.length, 24, `Should have 24 admin tools, got ${admin.length}`);
    assert.strictEqual(user.length, 2, `Should have 2 user tools, got ${user.length}`);
    assert.strictEqual(pub.length, 2, `Should have 2 public tools, got ${pub.length}`);
    assert.strictEqual(admin.length + user.length + pub.length, tools.length, 'Every tool is in a known role bucket');
  });
});
