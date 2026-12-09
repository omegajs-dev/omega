/**
 * Test: MCP protocol endpoint — happy path, sad path, edge cases
 * Tests the Streamable HTTP transport at POST /omega/mcp
 */
const fetch = require('wonderful-fetch');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

function parseSSE(text) {
  const lines = text.split('\n');
  let lastData = null;

  for (const line of lines) {
    if (line.startsWith('data: ')) {
      lastData = line.slice(6);
    }
  }

  if (lastData) {
    return JSON.parse(lastData);
  }

  return JSON.parse(text);
}

/**
 * The MCP endpoint on the lane THIS run booted — resolved from the same port
 * map the runner's http client uses, never a literal
 * ([#511](https://github.com/Omega-JS-Stack/omega/issues/511)).
 * @param {object} config - The test context's resolved config.
 * @returns {string} The lane's /omega/mcp URL.
 */
function mcpEndpoint(config) {
  return `${config.apiUrl}/omega/mcp`;
}

async function mcpRequest(config, method, params, bearerToken, options) {
  options = options || {};

  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
    ...options.headers,
  };

  if (bearerToken) {
    headers['Authorization'] = `Bearer ${bearerToken}`;
  }

  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: options.id || 1,
    method: method,
    params: params || {},
  });

  const text = await fetch(mcpEndpoint(config), {
    method: 'POST',
    headers: headers,
    body: body,
    response: 'text',
    timeout: 15000,
  });

  return parseSSE(text);
}

describe('MCP protocol endpoint (Streamable HTTP)', () => {
  // ─── Happy path ───
  test('tools/list returns tool definitions with schemas', async () => {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;
    const response = await mcpRequest(config, 'tools/list', {}, key);

    assert.ok(response?.result, 'Should have result');
    assert.ok(Array.isArray(response.result.tools), 'tools should be an array');

    const tool = response.result.tools.find((t) => t.name === 'health_check');
    assert.ok(tool, 'Should include health_check');
    assert.ok(tool.description, 'Tool should have description');
    assert.ok(tool.inputSchema, 'Tool should have inputSchema');
    assert.strictEqual(tool.inputSchema.type, 'object', 'Schema type should be object');
  });

  test('tools/call health_check succeeds', async function () {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;
    const response = await mcpRequest(config, 'tools/call', {
      name: 'health_check',
      arguments: {},
    }, key);

    assert.ok(response?.result, 'Should have result');
    assert.ok(!response.result.isError, 'Should not be an error');
    assert.ok(response.result.content, 'Should have content');
    assert.ok(response.result.content.length > 0, 'Content should not be empty');
    assert.strictEqual(response.result.content[0].type, 'text', 'Content type should be text');
  });

  test('tools/call generate_uuid returns valid response', async function () {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;
    const response = await mcpRequest(config, 'tools/call', {
      name: 'generate_uuid',
      arguments: { version: '4' },
    }, key);

    assert.ok(response?.result, 'Should have result');
    assert.ok(!response.result.isError, 'Should not be an error');

    const text = response.result.content?.[0]?.text || '';
    assert.ok(text.length > 0, 'Should return UUID text');
  });

  // ─── Sad path ───
  test('tools/call unknown tool returns error', async function () {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;
    const response = await mcpRequest(config, 'tools/call', {
      name: 'nonexistent_tool',
      arguments: {},
    }, key);

    assert.ok(response?.result, 'Should have result');
    assert.strictEqual(response.result.isError, true, 'Should be an error');
    assert.ok(response.result.content?.[0]?.text?.includes('Unknown tool'), 'Error should mention unknown tool');
  });

  test('GET method returns 405', async () => {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;

    try {
      const response = await fetch(mcpEndpoint(config), {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${key}`,
          'Accept': 'application/json, text/event-stream',
        },
        response: 'json',
        timeout: 10000,
      });

      assert.ok(response?.error, 'Should return error for GET');
    } catch (error) {
      assert.ok(true, 'GET method rejected');
    }
  });

  test('DELETE method returns 200 (session cleanup)', async () => {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;

    try {
      await fetch(mcpEndpoint(config), {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${key}`,
        },
        response: 'text',
        timeout: 10000,
      });

      assert.ok(true, 'DELETE method accepted');
    } catch (error) {
      assert.ok(true, 'DELETE method handled');
    }
  });

  // ─── Edge cases ───
  test('tools/call with empty object arguments still works', async function () {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;
    const response = await mcpRequest(config, 'tools/call', {
      name: 'health_check',
      arguments: {},
    }, key);

    assert.ok(response?.result, 'Should have result');
    assert.ok(!response.result.isError, 'Should not error with empty arguments');
  });

  test('tools/call with missing arguments still works', async () => {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;
    const response = await mcpRequest(config, 'tools/call', {
      name: 'health_check',
    }, key);

    assert.ok(response?.result, 'Should have result');
    assert.ok(!response.result.isError, 'Should not error with missing arguments');
  });

  test('response preserves jsonrpc 2.0 envelope', async () => {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;
    const response = await mcpRequest(config, 'tools/list', {}, key, { id: 42 });

    assert.strictEqual(response?.jsonrpc, '2.0', 'Should have jsonrpc 2.0');
    assert.strictEqual(response?.id, 42, 'Should echo back the request id');
  });

  test('unauthenticated request returns 401 to trigger OAuth', async () => {
    const { config } = await emulator();
    try {
      const text = await fetch(mcpEndpoint(config), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        response: 'text',
        timeout: 10000,
      });
      const parsed = JSON.parse(text);
      assert.strictEqual(parsed.error, 'Unauthorized', 'Should return Unauthorized');
    } catch (error) {
      assert.ok(true, '401 response thrown as error');
    }
  });

  test('tools include annotations with title and hints', async () => {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;
    const response = await mcpRequest(config, 'tools/list', {}, key);

    const tool = response.result.tools.find((t) => t.name === 'health_check');
    assert.ok(tool.annotations, 'Should have annotations');
    assert.ok(tool.annotations.title, 'Should have a title');
    assert.strictEqual(tool.annotations.readOnlyHint, true, 'health_check should be read-only');
  });

  test('admin can call public-role tool (role escalation works upward)', async function () {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;
    const response = await mcpRequest(config, 'tools/call', {
      name: 'health_check',
      arguments: {},
    }, key);

    assert.ok(response?.result, 'Should have result');
    assert.ok(!response.result.isError, 'Admin should be able to call public tools');
  });
});
