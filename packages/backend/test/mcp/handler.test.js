/**
 * Test: the HTTP MCP endpoint answers every request, a consumer mcp.js that
 * is refused included
 *
 * Each case serves the real `omega_api` dispatch on a real local server, with
 * the instance's cwd at a scratch folder holding the consumer's `mcp.js`, and
 * sends one `tools/list` request. A refused file answers a JSON-RPC 500 naming
 * it; an ES module file answers its tools.
 */
const path = require('node:path');
const { dispatch } = require('../../dist/omega/router.js');
const { bootOmega } = require('../helpers/_boot-omega.js');
const { serveOnce } = require('../helpers/_handler-cases.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, writeTree } = require('@omega.js/backend/test');

// One tools/list request through dispatch(), its status and body
const listTools = (omega) => serveOnce((req, res) => dispatch(omega, req, res), {
  path: '/omega/mcp',
  method: 'POST',
  headers: { 'Accept': 'application/json, text/event-stream', 'Authorization': 'Bearer no-such-key' },
  body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
});

// The JSON-RPC message of a body, plain JSON or its one SSE `data:` line
function message(text) {
  const data = text.split('\n').find((line) => line.startsWith('data: '));

  return JSON.parse(data ? data.slice('data: '.length) : text);
}

describe('MCP HTTP endpoint: the consumer mcp.js', () => {
  // The endpoint looks the caller's key up in Firestore through the default
  // firebase-admin app, which the run's emulator host initializes.
  test('a-commonjs-mcp-js-answers-a-json-rpc-500-naming-the-file', async () => {
    await emulator();
    const omega = bootOmega();
    omega.cwd = writeTree({
      'mcp.js': "module.exports = [{ name: 'list_notes', description: 'List notes', role: 'public', method: 'GET', path: '/notes' }];\n",
    }, 'omega-backend-handlers-');

    const answer = await listTools(omega);

    assert.strictEqual(answer.status, 500, 'the refusal is answered, not left hanging');
    assert.deepStrictEqual(message(answer.text), {
      jsonrpc: '2.0',
      error: {
        code: -32603,
        message: `${path.join(omega.cwd, 'mcp.js')} must be an ES module with one default export (export default [ ... ])`,
      },
    }, 'the JSON-RPC internal error names the file and the array form');
  });

  test('an-es-module-mcp-js-lists-its-tool', async () => {
    await emulator();
    const omega = bootOmega();
    omega.cwd = writeTree({
      'mcp.js': "export default [{ name: 'list_notes', description: 'List notes', role: 'public', method: 'GET', path: '/notes' }];\n",
    }, 'omega-backend-handlers-');

    const answer = await listTools(omega);
    const names = message(answer.text).result.tools.map((tool) => tool.name);

    assert.strictEqual(answer.status, 200, 'the list is answered');
    assert.ok(names.includes('list_notes'), 'the consumer tool is listed');
  });
});
