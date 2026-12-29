/**
 * Test: the HTTP MCP endpoint answers every request, a consumer mcp.js that
 * is refused included
 *
 * Each case serves the real `omega_api` dispatch on a real local server, with
 * the instance's cwd at a scratch folder holding the consumer's `mcp.js`, and
 * sends one `tools/list` request. A refused file answers a JSON-RPC 500 naming
 * it; an ES module file answers its tools. A program that cannot be looked up is told to
 * try again, and one of an account that is turned off is refused, each by the endpoint and by
 * the exchange of its sign-in.
 */
const path = require('node:path');
const { dispatch } = require('../../dist/omega/router.js');
const { bootOmega } = require('../lib/_boot-omega.js');
const { aroundReads, failLookups } = require('../lib/_firestore-faults.js');
const { serveOnce } = require('../lib/_handler-cases.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega } = require('../lib/_own-omega.js');
const { person, idTokenOf, tokenHolding } = require('../lib/_signup-lane.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, writeTree } = require('@omega.js/backend/test');

// One tools/list request through dispatch(), its status and body
const listTools = (omega, key = 'no-such-key') => serveOnce((req, res) => dispatch(omega, req, res), {
  path: '/omega/mcp',
  method: 'POST',
  headers: { 'Accept': 'application/json, text/event-stream', 'Authorization': `Bearer ${key}` },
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

  test('an-es-module-mcp-js-lists-its-tool-with-the-inputs-of-its-route', async () => {
    await emulator();
    const omega = bootOmega();
    omega.cwd = writeTree({
      'mcp.js': "export default [{ name: 'list_notes', description: 'List notes', role: 'public', method: 'GET', path: '/notes' }];\n",
      'schemas/notes/get.js': "export default () => ({ limit: { type: 'number', default: 20, description: 'How many notes' } });\n",
    }, 'omega-backend-handlers-');

    const answer = await listTools(omega);

    assert.strictEqual(answer.status, 200, answer.text);

    const tool = message(answer.text).result.tools.find(({ name }) => name === 'list_notes');

    assert.deepStrictEqual(tool?.inputSchema, {
      type: 'object',
      properties: { limit: { type: 'number', default: 20, description: 'How many notes' } },
    });
  });

  test('a-refused-tool-answers-a-json-rpc-500-carrying-the-refusal', async () => {
    await emulator();
    const omega = bootOmega();
    omega.cwd = writeTree({
      'mcp.js': "export default [{ name: 'list_notes', description: 'List notes', role: 'public', method: 'GET', path: '/notes', inputSchema: { type: 'object', properties: {} } }];\n",
      'schemas/notes/get.js': 'export default () => ({});\n',
    }, 'omega-backend-handlers-');

    const answer = await listTools(omega);

    assert.strictEqual(answer.status, 500, answer.text);
    assert.deepStrictEqual(message(answer.text).error, {
      code: -32603,
      message: '[@omega.js/backend:mcp] Consumer tool "list_notes" types its own inputSchema: a route tool\'s inputs are its route schema\'s',
    });
  });
});

const KEY = 'key-of-ada';
const ADA = person('ada');
const RECORD = 'users/ada';

/**
 * An instance over a project of the case's own that holds Ada, and every error it reported.
 * @param {object} [stored] - The parts of her record the case is about
 */
async function withAda(stored) {
  const { admin, projectId, changed } = await ownFirestore({
    docs: { [RECORD]: { auth: { uid: ADA.uid, email: ADA.email }, api: { clientId: 'client-of-ada', privateKey: KEY }, ...stored } },
    authUsers: [ADA],
  });
  const omega = ownOmega({ admin });
  const reports = [];
  // The error reports go to a cloud, so they are kept here
  omega.sentry = { captureException: ({ message, cause }) => reports.push([message, cause?.message]) };

  return { admin, projectId, changed, omega, reports };
}

/** The exchange of a program's sign-in: `code` for a key. */
const signIn = (omega, code) => serveOnce((req, res) => dispatch(omega, req, res), { path: '/omega/mcp/token', method: 'POST', body: { code } });

describe('MCP over HTTP: a program that cannot be looked up', () => {
  const TRY_AGAIN = 'Something went wrong on our side. Try again in a moment.';

  test('its-key-that-cannot-be-searched-for-answers-a-json-rpc-503-and-one-report', async () => {
    const { admin, omega, reports } = await withAda();
    failLookups(admin, [KEY]);

    const { status, text } = await listTools(omega, KEY);

    assert.strictEqual(status, 503, text);
    assert.deepStrictEqual(message(text), { jsonrpc: '2.0', error: { code: -32603, message: TRY_AGAIN } });
    assert.deepStrictEqual(reports, [[TRY_AGAIN, 'firestore unavailable']]);
  });

  test('its-sign-in-whose-record-cannot-be-read-answers-a-503-and-one-report', async () => {
    const { admin, projectId, omega, reports } = await withAda();
    aroundReads(admin, { before: async (docPath) => { if (docPath === RECORD) throw new Error('14 UNAVAILABLE: read failed'); } });

    const { status, text } = await signIn(omega, idTokenOf(ADA, projectId));

    assert.strictEqual(status, 503, text);
    assert.deepStrictEqual(JSON.parse(text), { error: 'server_error', error_description: TRY_AGAIN });
    assert.deepStrictEqual(reports, [[TRY_AGAIN, '14 UNAVAILABLE: read failed']]);
  });

  test('a-code-that-is-no-token-and-one-that-has-expired-answer-401-and-no-report', async () => {
    const { projectId, omega, reports } = await withAda();

    for (const code of ['no-token-at-all', idTokenOf(ADA, projectId, { expired: true })]) {
      const { status, text } = await signIn(omega, code);

      assert.deepStrictEqual([status, JSON.parse(text).error], [401, 'invalid_grant'], text);
    }

    assert.deepStrictEqual(reports, []);
  });

  test('a-code-whose-check-breaks-on-it-answers-401-and-no-report', async () => {
    const { omega, reports } = await withAda();

    const { status, text } = await signIn(omega, tokenHolding('{"aud":{"toString":1}}', { alg: 'RS256', typ: 'JWT', kid: 'a-key-of-google' }));

    assert.deepStrictEqual([status, JSON.parse(text).error], [401, 'invalid_grant'], text);
    assert.deepStrictEqual(reports, []);
  });
});

describe('MCP over HTTP: a program of an account that is turned off', () => {
  const TURNED_OFF = 'This account has been disabled. Please contact support.';
  // Her sign-in at Auth stays on: the emulator asks Auth about each token, which production does not
  const OFF = { auth: { uid: ADA.uid, email: ADA.email, disabled: true } };

  test('its-key-gets-no-tools-but-a-json-rpc-401-that-says-so-and-no-report', async () => {
    const { omega, reports } = await withAda(OFF);

    const { status, text } = await listTools(omega, KEY);

    assert.strictEqual(status, 401, text);
    const { jsonrpc, error } = message(text);
    assert.deepStrictEqual([jsonrpc, error?.message], ['2.0', TURNED_OFF]);
    assert.deepStrictEqual(reports, []);
  });

  for (const [which, stored] of [['the-key-it-has', OFF], ['a-new-key', { ...OFF, api: { clientId: 'client-of-ada' } }]]) {
    test(`its-sign-in-is-an-invalid-grant-that-says-so-and-never-gets-${which}`, async () => {
      const { projectId, omega, changed } = await withAda(stored);

      const { status, text } = await signIn(omega, idTokenOf(ADA, projectId));

      assert.strictEqual(status, 401, text);
      assert.deepStrictEqual(JSON.parse(text), { error: 'invalid_grant', error_description: TURNED_OFF });
      assert.deepStrictEqual(await changed(), []);
    });
  }
});
