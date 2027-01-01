/**
 * Test: MCP utility functions
 * Tests resolveAuthInfo, filterToolsByRole, loadConsumerTools, buildToolMap, and a route
 * tool's inputs read from its route schema, a consumer's and a built-in one's alike
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, writeTree } = require('@omega.js/backend/test');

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

  // --- A consumer's route tool takes its inputs from its route schema ---

  /** A staged folder of the case's own: its `mcp.js` exporting `tools` (source text), and its schema files. */
  const consumer = (tools, files = {}) => writeTree({ 'mcp.js': `export default [${tools}];\n`, ...files }, 'omega-backend-mcp-');
  const LIST_NOTES = "{ name: 'list_notes', description: 'List notes', method: 'GET', path: '/notes' }";
  const LIMIT = "{ type: 'number', default: 20, description: 'How many notes' }";

  /** The inputs the one tool of `cwd` offers. */
  const offeredBy = (cwd) => {
    const { loadConsumerTools } = require('../../dist/mcp/utils.js');

    return loadConsumerTools(cwd)[0].inputSchema;
  };

  test('a consumer route tool offers the fields of its method file', () => {
    const cwd = consumer(LIST_NOTES, {
      'schemas/notes/get.js': `export default () => ({ limit: ${LIMIT} });\n`,
      'schemas/notes/index.js': "export default () => ({ other: { type: 'string' } });\n",
    });

    assert.deepStrictEqual(offeredBy(cwd), {
      type: 'object',
      properties: { limit: { type: 'number', default: 20, description: 'How many notes' } },
    });
  });

  test('a consumer route tool with no method file offers the fields of index.js', () => {
    const cwd = consumer(LIST_NOTES, { 'schemas/notes/index.js': `export default () => ({ limit: ${LIMIT} });\n` });

    assert.deepStrictEqual(Object.keys(offeredBy(cwd).properties), ['limit']);
  });

  test('a consumer tool on a framework route offers the framework fields, whatever the consumer names alike', () => {
    for (const prefix of ['/omega', '/omega_api']) {
      const cwd = consumer(`{ name: 'read_doc', description: 'Read', method: 'GET', path: '${prefix}/admin/firestore' }`, {
        'schemas/admin/firestore/get.js': "export default () => ({ mine: { type: 'string' } });\n",
      });

      assert.deepStrictEqual(Object.keys(offeredBy(cwd).properties), ['path'], prefix);
    }
  });

  test('a consumer route whose first segment only starts like the framework prefix reads its own schemas', () => {
    const cwd = consumer("{ name: 'list_omegas', description: 'List', method: 'GET', path: '/omegatron' }", {
      'schemas/omegatron/get.js': "export default () => ({ mine: { type: 'string' } });\n",
    });

    assert.deepStrictEqual(Object.keys(offeredBy(cwd).properties), ['mine']);
  });

  test('a consumer tool on a route of the company offers the fields of the company schema', () => {
    const cwd = consumer("{ name: 'post_article', description: 'Post an article', method: 'POST', path: '/omega/company/articles' }", {
      'company-routes.json': '["articles"]',
      'schemas/articles/post.js': "export default () => ({ title: { type: 'string' } });\n",
    });

    assert.deepStrictEqual(Object.keys(offeredBy(cwd).properties), ['title']);
  });

  test('a consumer tool names its route schema when it differs from the path', () => {
    const cwd = consumer("{ name: 'export_items', description: 'Export', method: 'POST', path: '/items/export', schema: 'items' }", {
      'schemas/items/post.js': "export default () => ({ format: { type: 'string' } });\n",
    });

    assert.deepStrictEqual(Object.keys(offeredBy(cwd).properties), ['format']);
  });

  test('a consumer route tool that types its own inputSchema is refused by name', () => {
    const { loadConsumerTools } = require('../../dist/mcp/utils.js');
    const cwd = consumer("{ name: 'list_notes', description: 'List notes', method: 'GET', path: '/notes', inputSchema: { type: 'object', properties: {} } }", {
      'schemas/notes/get.js': 'export default () => ({});\n',
    });

    assert.throws(() => loadConsumerTools(cwd), {
      message: '[@omega.js/backend:mcp] Consumer tool "list_notes" types its own inputSchema: a route tool\'s inputs are its route schema\'s',
    });
  });

  test('a consumer tool with both a path and a handler is refused by name', () => {
    const { loadConsumerTools } = require('../../dist/mcp/utils.js');
    const cwd = consumer("{ name: 'list_notes', description: 'List notes', method: 'GET', path: '/notes', handler: async () => [] }", {
      'schemas/notes/get.js': 'export default () => ({});\n',
    });

    assert.throws(() => loadConsumerTools(cwd), {
      message: '[@omega.js/backend:mcp] Consumer tool "list_notes" names both a path and a handler: give it one',
    });
  });

  test('a consumer tool whose route has no schema file is refused naming the two files looked for', () => {
    const { loadConsumerTools } = require('../../dist/mcp/utils.js');

    assert.throws(() => loadConsumerTools(consumer(LIST_NOTES)), {
      message: '[@omega.js/backend:mcp] Consumer tool "list_notes" cannot read its route\'s schema: No schema for GET request: expected notes/get.js or notes/index.js',
    });
  });

  test('a consumer tool whose route schema fails to load is refused with the cause kept', () => {
    const { loadConsumerTools } = require('../../dist/mcp/utils.js');
    const cwd = consumer(LIST_NOTES, { 'schemas/notes/get.js': "export default () => { throw new TypeError('no config yet'); };\n" });

    assert.throws(() => loadConsumerTools(cwd), (error) => {
      assert.strictEqual(error.message, '[@omega.js/backend:mcp] Consumer tool "list_notes" cannot read its route\'s schema: no config yet');
      assert.strictEqual(error.cause instanceof TypeError, true, 'the cause is kept');

      return true;
    });
  });

  test('a consumer handler tool keeps the inputs it types, and no schema is looked for', () => {
    const cwd = consumer("{ name: 'count', description: 'Count', handler: async () => 1, inputSchema: { type: 'object', properties: { days: { type: 'number' } } } }");

    assert.deepStrictEqual(offeredBy(cwd), { type: 'object', properties: { days: { type: 'number' } } });
  });

  test('the same consumer file loaded twice answers the same list', () => {
    const { loadConsumerTools } = require('../../dist/mcp/utils.js');
    const cwd = consumer(LIST_NOTES, { 'schemas/notes/get.js': `export default () => ({ limit: ${LIMIT} });\n` });
    const first = loadConsumerTools(cwd);

    assert.deepStrictEqual(loadConsumerTools(cwd), first);
    assert.deepStrictEqual(Object.keys(first[0].inputSchema.properties), ['limit']);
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

    assert.strictEqual(admin.length, 29, `Should have 29 admin tools, got ${admin.length}`);
    assert.strictEqual(user.length, 2, `Should have 2 user tools, got ${user.length}`);
    assert.strictEqual(pub.length, 2, `Should have 2 public tools, got ${pub.length}`);
    assert.strictEqual(admin.length + user.length + pub.length, tools.length, 'Every tool is in a known role bucket');
  });

  test('the assembled list holds the 33 built-in tools, each named once', async () => {
    const tools = require('../../dist/mcp/tools/index.js');
    const names = tools.map((t) => t.name);

    assert.deepStrictEqual([...new Set(names)].sort(), [
      'cancel_subscription', 'create_backup', 'create_campaign', 'create_contact', 'create_post',
      'delete_campaign', 'delete_contact', 'delete_post', 'firestore_delete', 'firestore_query', 'firestore_read', 'firestore_write',
      'generate_uuid', 'get_contact', 'get_payment_portal', 'get_post', 'get_stats', 'get_subscription', 'get_user',
      'health_check', 'list_campaigns', 'list_orders', 'list_posts', 'list_users', 'refund_payment', 'run_cron', 'run_hook',
      'send_email', 'send_notification', 'sync_users', 'update_campaign', 'update_post', 'update_user',
    ]);
    assert.strictEqual(names.length, 33,`no name is served twice: ${names.join(', ')}`);
  });

  test('every built-in tool calls a route that answers its method', async () => {
    const tools = require('../../dist/mcp/tools/index.js');
    const { FRAMEWORK_ROUTES_DIR, resolveRoutePath } = require('../../dist/omega/framework-dirs.js');

    // Its schema is there too: the list does not assemble without one
    const lost = tools
      .filter((tool) => !fs.existsSync(path.join(FRAMEWORK_ROUTES_DIR, resolveRoutePath(tool), `${tool.method.toLowerCase()}.js`)))
      .map((tool) => `${tool.name}: ${tool.method} ${tool.path}`);

    assert.deepStrictEqual(lost, []);
  });

  test('create_campaign offers the campaign types the cron helper sends', async () => {
    const tools = require('../../dist/mcp/tools/index.js');
    const { CAMPAIGN_TYPES } = require('../../dist/omega/events/cron/helpers/marketing-campaigns.js');
    const createCampaign = tools.find((t) => t.name === 'create_campaign');

    assert.ok(createCampaign, 'create_campaign is served');
    assert.deepStrictEqual(createCampaign.inputSchema.properties.type.enum, CAMPAIGN_TYPES);
  });

  // --- Every built-in tool takes its inputs from its route schema ---

  /** The built tools, and the one of a name. */
  const builtTools = () => require('../../dist/mcp/tools/index.js');
  const builtTool = (name) => builtTools().find((t) => t.name === name);

  test('every built-in tool offers exactly its route schema as JSON Schema', async () => {
    const { routeInputSchema } = require('../../dist/mcp/utils.js');

    for (const tool of builtTools()) {
      assert.deepStrictEqual(tool.inputSchema, routeInputSchema(tool), `${tool.name} offers the ${tool.method} ${tool.path} schema`);
    }
  });

  test('every top-level field of every built-in tool carries a description', async () => {
    const bare = builtTools().flatMap((tool) => Object.entries(tool.inputSchema.properties)
      .filter(([, property]) => typeof property.description !== 'string' || !property.description.trim())
      .map(([key]) => `${tool.name}.${key}`));

    assert.deepStrictEqual(bare, [], 'every offered field is described');
  });

  test('the assembler refuses a built-in tool that types its own inputSchema, naming it', async () => {
    const { withRouteInputs } = require('../../dist/mcp/utils.js');
    const typed = { name: 'typed_tool', method: 'GET', path: '/omega/health', inputSchema: { type: 'object', properties: {} } };

    assert.throws(() => withRouteInputs([typed]), {
      message: '[@omega.js/backend:mcp] Built-in tool "typed_tool" types its own inputSchema: a route tool\'s inputs are its route schema\'s',
    });
  });

  test('the assembler refuses a built-in tool whose route has no schema', async () => {
    const { withRouteInputs } = require('../../dist/mcp/utils.js');

    assert.throws(() => withRouteInputs([{ name: 'nowhere', method: 'GET', path: '/omega/nowhere' }]), /No schema for GET request/);
  });

  test('the assembler returns a new list and leaves the tools it was handed untouched', async () => {
    const { withRouteInputs } = require('../../dist/mcp/utils.js');
    const tool = { name: 'health_check', method: 'GET', path: '/omega/health' };
    const [assembled] = withRouteInputs([tool]);

    assert.deepStrictEqual(assembled, { ...tool, inputSchema: { type: 'object', properties: {} } });
    assert.strictEqual('inputSchema' in tool, false, 'the handed tool is not changed');
  });

  test('no built-in tool offers a null default on a field that does not take null', async () => {
    const offenders = builtTools().flatMap((tool) => Object.entries(tool.inputSchema.properties)
      .filter(([, property]) => property.default === null && ![].concat(property.type).includes('null'))
      .map(([key]) => `${tool.name}.${key}`));

    assert.deepStrictEqual(offenders, []);
  });

  test('no built-in tool offers a default read off the request or the environment', async () => {
    assert.strictEqual('default' in builtTool('generate_uuid').inputSchema.properties.namespace, false, 'the uuid namespace is a secret');
    for (const name of ['get_subscription', 'cancel_subscription']) {
      assert.strictEqual('default' in builtTool(name).inputSchema.properties.uid, false, `${name}: the uid is the caller's`);
    }
  });

  test('create_post requires what its route requires and offers no status', async () => {
    const { properties, required } = builtTool('create_post').inputSchema;

    assert.deepStrictEqual([...required].sort(), ['body', 'description', 'headerImageURL', 'title', 'url']);
    assert.strictEqual('status' in properties, false, 'the route never reads a status');
  });

  // An assistant that lost an answer sends the post again, and has only these words to go by
  test('create_post says that a taken address is refused, and its id that a retry sends the same one', async () => {
    const { description, inputSchema: { properties } } = builtTool('create_post');

    assert.match(description, /address that a post has already is refused/);
    assert.match(properties.id.description, /same id when you send the same post again/);
  });

  test('update_post offers each field of a post, asks for the url alone and gives no field of the post a default', async () => {
    const { properties, required } = builtTool('update_post').inputSchema;

    assert.deepStrictEqual(required, ['url']);
    assert.deepStrictEqual(Object.keys(properties).sort(), ['author', 'body', 'categories', 'deploy', 'description', 'headerImageURL', 'tags', 'target', 'title', 'url']);
    assert.deepStrictEqual(Object.keys(properties).filter((key) => 'default' in properties[key]), ['deploy']);
  });

  test('delete_post is an admin\'s, asks for a path alone and says that it destroys', async () => {
    const { role, method, path: address, annotations, inputSchema } = builtTool('delete_post');

    assert.deepStrictEqual([role, method, address], ['admin', 'DELETE', '/omega/admin/posts']);
    assert.deepStrictEqual(inputSchema.required, ['path']);
    assert.deepStrictEqual(Object.keys(inputSchema.properties).sort(), ['deploy', 'path', 'target']);
    assert.deepStrictEqual([annotations.readOnlyHint, annotations.destructiveHint], [false, true]);
  });

  // An assistant asks before a call that destroys, and never before one that only reads
  for (const [name, address, required, hint] of [
    ['firestore_delete', 'DELETE /omega/admin/firestore', ['path'], 'destructiveHint'],
    ['list_posts', 'GET /omega/admin/posts', undefined, 'readOnlyHint'],
    ['list_users', 'GET /omega/admin/users', undefined, 'readOnlyHint'],
    ['list_orders', 'GET /omega/payments/orders', undefined, 'readOnlyHint'],
    ['get_contact', 'GET /omega/marketing/contacts', ['email'], 'readOnlyHint'],
  ]) {
    test(`${name} is an admin's, calls ${address} and says whether it destroys`, async () => {
      const { role, method, path: served, annotations, inputSchema } = builtTool(name);

      assert.deepStrictEqual([role, `${method} ${served}`, inputSchema.required], ['admin', address, required]);
      assert.deepStrictEqual(['readOnlyHint', 'destructiveHint'].filter((key) => annotations[key] === true), [hint]);
    });
  }

  test('update_user is an admin\'s, calls PUT /omega/admin/users, asks for the account alone and changes everything of it', async () => {
    const { role, method, path: served, inputSchema } = builtTool('update_user');

    assert.deepStrictEqual([role, `${method} ${served}`, inputSchema.required], ['admin', 'PUT /omega/admin/users', ['uid']]);
    assert.deepStrictEqual(Object.keys(inputSchema.properties).sort(), ['disabled', 'expires', 'plan', 'roles', 'uid']);
  });

  // The admin key it is called with has no plan of its own, so the plan it ends is named
  test('cancel_subscription takes whose plan it ends', async () => {
    const { properties, required } = builtTool('cancel_subscription').inputSchema;

    assert.deepStrictEqual(Object.keys(properties).sort(), ['confirmed', 'feedback', 'reason', 'skipGuards', 'uid']);
    assert.deepStrictEqual(required, ['confirmed']);
  });

  test('each tool requires what its route refuses without, and nothing more', async () => {
    assert.deepStrictEqual(builtTool('send_email').inputSchema.required, ['to']);
    assert.deepStrictEqual(builtTool('firestore_write').inputSchema.required, ['path']);

    for (const name of ['firestore_query', 'send_notification', 'create_backup']) {
      assert.strictEqual('required' in builtTool(name).inputSchema, false, `${name} requires nothing`);
    }

    assert.deepStrictEqual(builtTool('create_backup').inputSchema.properties, {}, 'create_backup offers no field');
  });

  test('firestore_write offers the document as it was read, and says what it is for', async () => {
    const { before } = builtTool('firestore_write').inputSchema.properties;

    assert.strictEqual(before?.description, 'The document as you read it, whole. The write is refused with a 409 when the stored one is another by now, or gone. Without it nothing is compared');
    assert.ok([].concat(before.type).includes('object'), `it takes a document: ${before.type}`);
  });

  test('list_users offers its page size with the default the route takes', async () => {
    const { description, ...limit } = builtTool('list_users').inputSchema.properties.limit;

    assert.deepStrictEqual(limit, { type: 'number', default: 20 }, 'the route clamps into 1 to 100, so no bound is offered');
    assert.ok(description, 'the page size is described');
  });

  test('get_stats offers only what a query string carries to its route: a boolean', async () => {
    assert.strictEqual(builtTool('get_stats').inputSchema.properties.update.type, 'boolean');
  });

  test('the campaign tools require what their routes require', async () => {
    assert.deepStrictEqual(builtTool('create_campaign').inputSchema.required.sort(), ['name', 'subject']);
    assert.deepStrictEqual(builtTool('update_campaign').inputSchema.required, ['id']);
    assert.deepStrictEqual(builtTool('delete_campaign').inputSchema.required, ['id']);
  });

  test('update_campaign offers no default', async () => {
    const { properties } = builtTool('update_campaign').inputSchema;

    assert.deepStrictEqual(Object.keys(properties).filter((key) => 'default' in properties[key]), [], 'an omitted field is never written, so none has a fallback');
  });
});
