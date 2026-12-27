/**
 * Test: the MCP tool call (src/mcp/call-tool.js): a consumer handler tool runs
 * with the request's Context and the caller it resolved, a route tool goes
 * through the client
 *
 * The Context is REAL, built on an Omega instance booted from the bundled
 * fixture (test/lib/_boot-omega.js), with its caller set the way authenticate()
 * stores one. The tool that counts reads a project of its own on the emulator. The
 * route case stubs the client: its wire is pinned by test/mcp/client.test.js.
 */
const Context = require('../../dist/omega/context.js');
const { User } = require('../../dist/omega/helpers/account.js');
const { callTool } = require('../../dist/mcp/call-tool.js');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { bootOmega } = require('../lib/_boot-omega.js');
const { aroundReads } = require('../lib/_firestore-faults.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega } = require('../lib/_own-omega.js');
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

describe('MCP callTool(): a handler tool that fails is reported when the fault is ours', () => {
  /** Call a tool that runs `handler`, on an instance of the case's own: what it says, and every error reported. */
  async function callFailing(handler, options) {
    const instance = ownOmega(options);
    const reported = [];
    // The error reports go to a cloud, so they are kept here
    instance.sentry = { captureException: ({ message, cause }) => reported.push([message, cause?.message]) };
    const ctx = new Context(instance);

    const { isError, content: [{ text }] } = await callTool({
      tool: { name: 'count_visit', _consumer: true, handler }, ctx, user: ctx.user, omega: instance, client: recordingClient({}), args: {},
    });

    return { isError, text, reported };
  }

  test('one-that-counts-a-visitor-whose-counter-cannot-be-read-says-try-again-and-makes-one-report', async () => {
    const { admin } = await ownFirestore();
    aroundReads(admin, { before: async (docPath) => { if (docPath === 'usage/203.0.113.9') throw new Error('14 UNAVAILABLE: read failed'); } });

    const answer = await callFailing(({ ctx }) => ctx.usage.forKey('203.0.113.9').consume('requests'), { admin });

    const tryAgain = 'Something went wrong on our side. Try again in a moment.';
    assert.deepStrictEqual(answer, { isError: true, text: `Error calling count_visit: ${tryAgain}`, reported: [[tryAgain, '14 UNAVAILABLE: read failed']] });
  });

  test('one-that-refuses-its-caller-says-so-and-makes-no-report', async () => {
    const answer = await callFailing(async () => { throw errorWithCode('Sign in to count your visits', 401); });

    assert.deepStrictEqual(answer, { isError: true, text: 'Error calling count_visit: Sign in to count your visits', reported: [] });
  });
});
