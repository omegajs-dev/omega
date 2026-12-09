/**
 * This brand's own provider (`src/connections/sandbox-pkce.js`), end to end
 * over the real routes: the lane loads it, `pkce: 'S256'` puts the challenge
 * on the authorize URL and keeps the verifier in `usage/<uid>`, the exchange
 * posts that verifier, and the record lands at `users/<uid>.connections
 * ['sandbox-pkce'][<identity id>]` with the one-time session deleted.
 *
 * The one stand-in is the authorization server: a plain node server on the
 * provider's own token URL (`http://127.0.0.1:5310`), booted here, recording
 * what the exchange posted.
 */

const http = require('http');
const crypto = require('crypto');
const assert = require('node:assert/strict');
const { describe, test, after, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
const provider = require('../../src/connections/sandbox-pkce.js').default;

const PROVIDER_ID = 'sandbox-pkce';
const TOKEN_URL = new URL(provider.urls.token);

// What the fake authorization server answers the exchange with
const TOKEN_RESPONSE = {
  access_token: 'sandbox-access-token',
  refresh_token: 'sandbox-refresh-token',
  token_type: 'Bearer',
  expires_in: 3600,
  scope: 'sandbox:read',
  user_id: 'sandbox-user-771',
};

/** base64url(sha256(verifier)): RFC 7636's S256, computed here independently. */
function challengeFor(verifier) {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

/**
 * Boot the fake authorization server, recording every body it is posted.
 * @param {object[]} received - The sink for the posted bodies
 * @returns {Promise<object>} The listening server
 */
function startAuthServer(received) {
  const server = http.createServer((request, response) => {
    const chunks = [];

    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      received.push({
        url: request.url,
        body: Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString())),
      });

      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(TOKEN_RESPONSE));
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(TOKEN_URL.port), '127.0.0.1', () => resolve(server));
  });
}

describe('Connections: the brand-defined sandbox-pkce provider, authorize → tokenize', () => {
  const step = steps();
  // What the steps hand each other: the server and what it received, and the authorize leg's state.
  const state = { received: [] };

  // The listening socket is the one thing that must be given back, or the file
  // never exits. (Firestore state is flushed at the START of every run.)
  after(async () => {
    if (state.server) {
      await new Promise((resolve) => state.server.close(resolve));
    }
  });

  test('boot-the-fake-authorization-server', step(async () => {
    state.server = await startAuthServer(state.received);
  }));

  test('authorize-carries-the-challenge-and-stores-the-verifier', step(async () => {
    const { http: request, firestore, accounts } = await emulator();
    const response = await request.as('basic').get('omega/user/connections', {
      provider: PROVIDER_ID,
      action: 'authorize',
      redirect: false,
    });

    assertSuccess(response, 'a provider only the BRAND ships is loaded by the lane');

    const url = new URL(response.data.url);

    assert.strictEqual(url.origin + url.pathname, provider.urls.authorize, "the brand provider's own authorize url");
    assert.strictEqual(url.searchParams.get('code_challenge_method'), 'S256', 'the declaration is enough to turn PKCE on');
    assert.ok(url.searchParams.get('code_challenge'), 'and the challenge rides the URL');
    assert.strictEqual(url.searchParams.get('code_verifier'), null, 'the verifier never does');

    state.encryptedState = url.searchParams.get('state');
    state.challenge = url.searchParams.get('code_challenge');

    const usage = await firestore.get(`usage/${accounts.basic.uid}`);
    const session = usage?.connections?.[PROVIDER_ID];

    assert.ok(session?.verifier, 'the verifier is stored server-side, beside the CSRF token');
    assert.strictEqual(challengeFor(session.verifier), state.challenge, 'and it is the one the published challenge hashes from');

    state.verifier = session.verifier;
  }));

  test('tokenize-sends-the-verifier-and-lands-the-record', step(async () => {
    const { http: request, firestore, accounts } = await emulator();
    const response = await request.as('basic').post('omega/user/connections', {
      action: 'tokenize',
      code: 'sandbox-authorization-code',
      encryptedState: state.encryptedState,
    });

    assertSuccess(response, 'the exchange completes');

    const exchange = state.received.find((entry) => entry.url.startsWith('/token'));

    assert.ok(exchange, 'the token endpoint was called');
    assert.strictEqual(exchange.body.code_verifier, state.verifier, 'with the verifier the authorize leg minted');
    assert.strictEqual(exchange.body.grant_type, 'authorization_code', 'as an authorization-code exchange');
    assert.strictEqual(exchange.body.code, 'sandbox-authorization-code', 'carrying the code');

    const user = await firestore.get(`users/${accounts.basic.uid}`);
    const record = user?.connections?.[PROVIDER_ID]?.[TOKEN_RESPONSE.user_id];

    assert.ok(record, 'the connection is recorded under the user, keyed by its identity id');
    assert.strictEqual(record.token.access_token, TOKEN_RESPONSE.access_token, 'with the access token');
    assert.strictEqual(record.token.refresh_token, TOKEN_RESPONSE.refresh_token, 'and the refresh token');
    assert.strictEqual(record.identity.id, TOKEN_RESPONSE.user_id, "and the provider's own identity");
    assert.strictEqual(record.type, 'oauth2', 'and the KIND of connection it is');

    const usage = await firestore.get(`usage/${accounts.basic.uid}`);

    assert.strictEqual(usage?.connections?.[PROVIDER_ID], undefined, 'the one-time session (CSRF + verifier) is deleted');
  }));
});
