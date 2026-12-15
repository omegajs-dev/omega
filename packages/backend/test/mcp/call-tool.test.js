/**
 * Test: the MCP tool call (src/mcp/call-tool.js): a consumer handler tool runs
 * with the request's Context and the caller it resolved, a route tool goes
 * through the client
 *
 * The Context is REAL, built on an Omega instance booted from the bundled
 * fixture (test/lib/_boot-omega.js), with its caller set the way
 * authenticate() stores one, so the file runs with or without an emulator. The
 * route case stubs the client: its wire is pinned by test/mcp/client.test.js.
 */
const Context = require('../../dist/omega/context.js');
const { User } = require('../../dist/omega/helpers/account.js');
const { callTool } = require('../../dist/mcp/call-tool.js');
const { bootOmega } = require('../lib/_boot-omega.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

let booted = null;
const omega = () => (booted = booted || bootOmega());

// A client that records its calls and answers a fixed body
function recordingClient(answer) {
  const calls = [];

  return {
    calls,
    async call(method, path, params) {
      calls.push({ method, path, params });
      return answer;
    },
  };
}

describe('MCP callTool(): handler tools get the caller, route tools the client', () => {
  test('a-handler-tool-receives-the-context-and-its-caller', async () => {
    const ctx = new Context(omega());

    // Where authenticate() stores the caller it resolved
    ctx._services.user = new User({ auth: { uid: 'u1', email: 'u1@example.com' } });

    const seen = [];
    const client = recordingClient({});
    const tool = {
      name: 'whoami',
      _consumer: true,
      handler: async (received) => {
        seen.push(received);
        return { uid: received.user.uid };
      },
    };

    const result = await callTool({ tool, ctx, user: ctx.user, omega: omega(), client, args: { a: 1 } });

    assert.strictEqual(seen.length, 1, 'the handler ran once');
    // Compared as booleans: a failed compare of a ctx or an instance prints the env it runs on
    assert.strictEqual(seen[0].ctx === ctx, true, 'ctx is the request\'s Context');
    assert.strictEqual(seen[0].user.uid, 'u1', 'user is the caller the Context holds');
    assert.strictEqual(seen[0].user.authenticated, true, 'a signed-in caller');
    assert.strictEqual(seen[0].omega === omega(), true, 'omega is the instance');
    assert.deepStrictEqual(seen[0].params, { a: 1 }, 'params are the tool arguments');
    assert.strictEqual(client.calls.length, 0, 'a handler tool never goes over HTTP');
    assert.deepStrictEqual(JSON.parse(result.content[0].text), { uid: 'u1' }, 'the answer is the text content');
  });

  test('a-route-tool-goes-through-the-client', async () => {
    const ctx = new Context(omega());
    const client = recordingClient({ ok: true });
    const tool = { name: 'list_notes', _consumer: true, method: 'GET', path: '/notes' };

    const result = await callTool({ tool, ctx, user: ctx.user, omega: omega(), client, args: { limit: 5 } });

    assert.deepStrictEqual(client.calls, [{ method: 'GET', path: '/notes', params: { limit: 5 } }], 'one call, as declared');
    assert.deepStrictEqual(JSON.parse(result.content[0].text), { ok: true }, 'the answer is the text content');
    assert.strictEqual(result.isError, undefined, 'not an error');
  });

  test('a-throw-becomes-an-error-result-naming-the-tool', async () => {
    const ctx = new Context(omega());
    const tool = {
      name: 'boom',
      _consumer: true,
      handler: async () => {
        throw new Error('it broke');
      },
    };

    const result = await callTool({ tool, ctx, user: ctx.user, omega: omega(), client: recordingClient({}), args: {} });

    assert.strictEqual(result.isError, true, 'flagged as an error');
    assert.strictEqual(result.content[0].text, 'Error calling boom: it broke', 'naming the tool and the message');
  });
});
