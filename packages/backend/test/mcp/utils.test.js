/**
 * Test: MCP utility functions
 * Tests resolveAuthInfo, filterToolsByRole, loadConsumerTools, buildToolMap
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/backend/test');

describe('MCP utility functions', () => {
  // --- resolveAuthInfo ---
  test('resolveAuthInfo: admin key returns admin role', async () => {
    const { resolveAuthInfo } = require('../../dist/mcp/utils.js');
    const result = resolveAuthInfo('test-admin-key', { env: ownEnv({ OMEGA_ADMIN_KEY: 'test-admin-key' }) });

    assert.strictEqual(result.role, 'admin', 'Should be admin');
    assert.strictEqual(result.authType, 'adminKey', 'Should be adminKey type');
    assert.strictEqual(result.token, 'test-admin-key', 'Token should match');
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
    const result = resolveAuthInfo('any-token', { env: ownEnv(['OMEGA_ADMIN_KEY']) });

    assert.strictEqual(result.role, 'user', 'Non-empty token with no config key should be user');
  });

  test('resolveAuthInfo: only the whole admin key is the admin, whatever its length', async () => {
    const { resolveAuthInfo } = require('../../dist/mcp/utils.js');
    const env = ownEnv({ OMEGA_ADMIN_KEY: 'test-admin-key' });

    // One character off, cut short, run long, in another case, and of as many characters but more bytes
    for (const token of ['test-admin-kez', 'test-admin', 'test-admin-key-2', 'TEST-ADMIN-KEY', 'test-admin-kéy']) {
      assert.strictEqual(resolveAuthInfo(token, { env }).role, 'user', `${token} is not the admin key`);
    }

    assert.strictEqual(resolveAuthInfo('test-admin-key', { env }).role, 'admin', 'and the key itself is');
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
    const tools = require('../../dist/mcp/tools/index.js');

    const missing = tools.filter((t) => !t.role);
    assert.strictEqual(missing.length, 0, `All tools should have roles, missing: ${missing.map((t) => t.name).join(', ')}`);
  });

  test('every built-in route tool path is the path as served, under /omega/', async () => {
    const tools = require('../../dist/mcp/tools/index.js');

    const stray = tools.filter((t) => !t.path.startsWith('/omega/'));
    assert.strictEqual(stray.length, 0, `Every built-in path is /omega/<route>, stray: ${stray.map((t) => `${t.name}=${t.path}`).join(', ')}`);
  });

  test('role distribution matches expected counts', async () => {
    const tools = require('../../dist/mcp/tools/index.js');

    const admin = tools.filter((t) => t.role === 'admin');
    const user = tools.filter((t) => t.role === 'user');
    const pub = tools.filter((t) => t.role === 'public');

    assert.strictEqual(admin.length, 24, `Should have 24 admin tools, got ${admin.length}`);
    assert.strictEqual(user.length, 2, `Should have 2 user tools, got ${user.length}`);
    assert.strictEqual(pub.length, 2, `Should have 2 public tools, got ${pub.length}`);
    assert.strictEqual(admin.length + user.length + pub.length, tools.length, 'Every tool is in a known role bucket');
  });

  test('the assembled list holds the 28 built-in tools, each named once', async () => {
    const tools = require('../../dist/mcp/tools/index.js');
    const names = tools.map((t) => t.name);

    assert.deepStrictEqual([...new Set(names)].sort(), [
      'cancel_subscription', 'create_backup', 'create_campaign', 'create_contact', 'create_post',
      'delete_campaign', 'delete_contact', 'firestore_query', 'firestore_read', 'firestore_write',
      'generate_uuid', 'get_payment_portal', 'get_post', 'get_stats', 'get_subscription', 'get_user',
      'health_check', 'list_campaigns', 'list_users', 'refund_payment', 'run_cron', 'run_hook',
      'send_email', 'send_notification', 'set_user_disabled', 'sync_users', 'update_campaign', 'update_post',
    ]);
    assert.strictEqual(names.length, 28, `no name is served twice: ${names.join(', ')}`);
  });

  test('create_campaign offers the campaign types the cron helper sends', async () => {
    const tools = require('../../dist/mcp/tools/index.js');
    const { CAMPAIGN_TYPES } = require('../../dist/omega/events/cron/helpers/marketing-campaigns.js');
    const createCampaign = tools.find((t) => t.name === 'create_campaign');

    assert.ok(createCampaign, 'create_campaign is served');
    assert.deepStrictEqual(createCampaign.inputSchema.properties.type.enum, CAMPAIGN_TYPES);
  });
});
