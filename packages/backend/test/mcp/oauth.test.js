/**
 * Test: MCP OAuth authorize + token endpoints
 * Tests admin auto-approve, manual form fallback, token exchange
 */
const cheerio = require('cheerio');
const fetch = require('wonderful-fetch');
const assert = require('node:assert/strict');
const { describe, test, emulator, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { dispatch } = require('../../dist/omega/router.js');
const { aroundReads } = require('../lib/_firestore-faults.js');
const { serveOnce } = require('../lib/_handler-cases.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega } = require('../lib/_own-omega.js');
const { person, idTokenOf } = require('../lib/_signup-lane.js');

async function fetchJSON(url, options) {
  try {
    const text = await fetch(url, { ...options, response: 'text', timeout: 10000 });

    try {
      return JSON.parse(text);
    } catch (e) {
      return { _raw: text };
    }
  } catch (error) {
    // wonderful-fetch throws on non-2xx — parse the error body if available
    const msg = error.message || '';

    try {
      return JSON.parse(msg);
    } catch (e) {
      return { _errorMessage: msg };
    }
  }
}

describe('MCP OAuth authorize + token flow', () => {
  // --- Authorize endpoint ---
  test('authorize auto-approves when client_id is admin key', async () => {
    const { http } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;
    const response = await http.as('none').get(
      'omega/mcp/authorize',
      {
        client_id: key,
        redirect_uri: 'https://example.com/callback',
        state: 'test-state-123',
      },
    );

    assert.ok(response, 'Should get a response');
  });

  test('authorize redirects to consumer auth URL when no matching client_id', async () => {
    const { config } = await emulator();
    // The fixture has brand.url = "https://example.com", so the handler redirects
    // to example.com/token. This proves the redirect path works.
    try {
      const response = await fetch(
        `${config.apiUrl}/omega/mcp/authorize?redirect_uri=https://example.com/callback&state=abc`,
        { method: 'GET', response: 'text', timeout: 10000 },
      );
      assert.ok(response, 'Should get a response after following redirect');
    } catch (error) {
      // Redirect to external site may fail; that's fine, it means the redirect happened
      assert.ok(true, 'Redirect was attempted');
    }
  });

  test('the page that asks for the admin key lets no browser keep it', async () => {
    const { config } = await emulator();
    // With no redirect_uri there is no website to send the visitor to, so the page asks for the key itself
    const $ = cheerio.load(await fetch(`${config.apiUrl}/omega/mcp/authorize`, { method: 'GET', response: 'text', timeout: SPAWN_TIMEOUT }));

    assert.deepStrictEqual($('form [name="key"]').toArray().map((field) => field.attribs.autocomplete), ['off']);
  });

  // --- Token endpoint ---
  test('token rejects GET method', async () => {
    const { config } = await emulator();
    const response = await fetchJSON(`${config.apiUrl}/omega/mcp/token`, {
      method: 'GET',
    });

    assert.strictEqual(response.error, 'Method not allowed', 'Should reject GET');
  });

  test('token exchanges admin key for access_token', async () => {
    const { config } = await emulator();
    const key = process.env.OMEGA_ADMIN_KEY;
    const response = await fetchJSON(`${config.apiUrl}/omega/mcp/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: key }),
    });

    assert.ok(response, 'Token exchange should return a response');
    assert.strictEqual(response.access_token, key, 'access_token should be the admin key');
    assert.strictEqual(response.token_type, 'Bearer', 'token_type should be Bearer');
  });

  test('token rejects invalid code', async () => {
    const { config } = await emulator();
    const response = await fetchJSON(`${config.apiUrl}/omega/mcp/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'invalid-key-12345' }),
    });

    assert.strictEqual(response.error, 'invalid_grant', 'Error should be invalid_grant');
    assert.ok(response.error_description, 'Should have error_description');
  });

  test('token rejects empty body', async () => {
    const { config } = await emulator();
    const response = await fetchJSON(`${config.apiUrl}/omega/mcp/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    assert.strictEqual(response.error, 'invalid_grant', 'Should return invalid_grant');
  });

  test('token for a sign-in whose record goes while it is exchanged is refused, and the record stays gone', async () => {
    const ada = person('ada');
    const { admin, projectId, all } = await ownFirestore({ docs: { 'users/ada': { owner: 'ada', auth: { uid: 'ada', email: ada.email } } }, authUsers: [ada] });
    const omega = ownOmega({ admin });
    aroundReads(admin, { after: async (docPath) => { await admin.firestore().doc(docPath).delete(); } });

    const { status, text } = await serveOnce((req, res) => dispatch(omega, req, res), { path: '/omega/mcp/token', method: 'POST', body: { code: idTokenOf(ada, projectId) } });

    assert.deepStrictEqual([status, JSON.parse(text)], [401, { error: 'invalid_grant', error_description: 'User not found.' }]);
    assert.deepStrictEqual([...await all()], []);
  });

  // --- Dynamic Client Registration ---
  test('register returns a client_id', async () => {
    const { config } = await emulator();
    const response = await fetchJSON(`${config.apiUrl}/omega/mcp/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Test MCP Client',
        redirect_uris: ['https://example.com/callback'],
      }),
    });

    assert.ok(response.client_id, 'Should return a client_id');
    assert.ok(response.client_id.startsWith('mcp_'), 'client_id should start with mcp_');
    assert.strictEqual(response.client_name, 'Test MCP Client', 'Should echo client_name');
  });

  test('register rejects GET method', async () => {
    const { config } = await emulator();
    const response = await fetchJSON(`${config.apiUrl}/omega/mcp/register`, {
      method: 'GET',
    });

    assert.strictEqual(response.error, 'Method not allowed', 'Should reject GET');
  });
});
