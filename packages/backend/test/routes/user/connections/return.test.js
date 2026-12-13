/**
 * Test: routes/user/connections: the optional `returnUrl` path on `authorize`,
 * so a brand page that starts a connect gets the user back to itself. It rides
 * the SAME encrypted state the CSRF token does and comes back out of `tokenize`.
 *
 * It takes a PATH, and the 400 is what makes it one: an absolute URL, a
 * protocol-relative `//host`, a backslash, whitespace or a `javascript:` scheme
 * is an off-site destination for a value the browser is about to be sent to.
 * Offline: the routes are called directly with a hand-rolled ctx, a recording
 * Firestore stand-in, and a brand-directory fixture provider whose grant steps
 * are overrides: no emulator, no network, no provider.
 */
const path = require('path');
const jetpack = require('fs-jetpack');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const getRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/get.js'));
const postRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/post.js'));
const { decryptState } = require('../../../../dist/omega/routes/user/connections/_state.js');
const assert = require('node:assert/strict');
const { describe, test, after, applyEnv, mkTmp } = require('@omega.js/backend/test');
const { recordingFirestore } = require('../../../lib/_recording-firestore.js');

const PROVIDER_ID = 'return-fixture-784';
const PROVIDER_ENV_KEY = 'RETURN_FIXTURE_784';
const CALLER_UID = 'caller-784';
const RETURN_URL = '/dashboard/channels?tab=live#connections';

// The credentials the lane resolves for the fixture provider, put back after the file.
const restoreEnv = applyEnv({
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_ID`]: 'client-id-784',
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_SECRET`]: 'client-secret-784',
});

// A provider that overrides every network step, so the whole lane runs with no
// authorization server behind it.
const PROVIDER_SOURCE = [
  'export default {',
  `  provider: '${PROVIDER_ID}',`,
  "  name: 'Return Fixture',",
  "  urls: { authorize: 'https://provider.test/a', token: 'https://provider.test/t' },",
  "  async exchange() { return { access_token: 'access-784', refresh_token: 'refresh-784', token_type: 'Bearer', expires_in: 3600, scope: 'identify' }; },",
  "  async identity() { return { id: 'return-fixture-user' }; },",
  '};',
].join('\n');

/** The lane, wired: a brand provider dir, a recording Firestore, and a ctx. */
function lane(docs) {
  const cwd = mkTmp('omega-connections-784-');

  jetpack.write(path.join(cwd, 'connections', `${PROVIDER_ID}.js`), PROVIDER_SOURCE);

  const { admin, writes } = recordingFirestore({ docs: docs || {} });

  const omega = {
    cwd,
    firebase: { admin },
    project: { websiteUrl: 'https://brand.test' },
    config: {},
  };

  const responses = [];

  const ctx = {
    omega,
    metadata: () => ({}),
    log() {},
    respond: (message, options) => {
      responses.push({ message, options: options || {} });
      return { message, options: options || {} };
    },
    redirect: (url) => ({ url }),
    meta: { startTime: { timestamp: 'now', timestampUNIX: 1 } },
  };

  return { ctx, writes, responses };
}

/** The caller, as authenticate() resolved them. */
function userFor(uid) {
  return { authenticated: true, auth: { uid }, roles: { admin: false } };
}

/** The last thing the route answered. */
function answered(responses) {
  return responses[responses.length - 1] || {};
}

/**
 * One authorize leg: the encrypted state it minted, and the CSRF token it
 * stored — everything tokenize needs to spend it.
 */
async function authorize(settings) {
  const { ctx, writes, responses } = lane();

  await getRoute({
    ctx,
    user: userFor(CALLER_UID),
    data: { provider: PROVIDER_ID, action: 'authorize', redirect: false, ...settings },
  });

  const response = answered(responses);
  const session = writes.find((entry) => entry.path === `usage/${CALLER_UID}`);
  const url = response.message && response.message.url;

  return {
    response,
    writes,
    csrf: session && session.payload.connections[PROVIDER_ID].csrf,
    encryptedState: url ? new URL(url).searchParams.get('state') : null,
  };
}

/** The tokenize leg that spends an authorize leg's state. */
async function tokenize({ csrf, encryptedState }) {
  const { ctx, responses } = lane({
    [`usage/${CALLER_UID}`]: { connections: { [PROVIDER_ID]: { csrf, verifier: null, createdAt: Date.now() } } },
  });

  await postRoute({
    ctx,
    user: userFor(CALLER_UID),
    data: { action: 'tokenize', code: 'auth-code-784', encryptedState },
  });

  return answered(responses);
}

describe('Connections: the optional returnUrl path on authorize', () => {
  after(() => {
    restoreEnv();
  });

  test('a-valid-returnurl-rides-the-state-and-comes-back-at-tokenize', async () => {
    const leg = await authorize({ returnUrl: RETURN_URL });

    assert.strictEqual(leg.response.options.code, undefined, `a path on the site is accepted: ${leg.response.message}`);
    assert.ok(leg.encryptedState, 'the authorize url carries the encrypted state');

    // The path is CARRIED, not answered: the browser leaves for the provider
    // in between, and the state is the only thing that survives the trip
    const state = decryptState(leg.encryptedState);

    assert.strictEqual(state.returnUrl, RETURN_URL, 'the state carries the path, query and hash included');
    assert.strictEqual(JSON.stringify(leg.writes).includes(RETURN_URL), false, 'and the one-time session stores nothing of it');

    const tokenized = await tokenize(leg);

    assert.strictEqual(tokenized.options.code, undefined, `the exchange still completes: ${tokenized.message}`);
    assert.strictEqual(tokenized.message.success, true, 'reporting success');
    assert.strictEqual(tokenized.message.returnUrl, RETURN_URL, 'and the answer names where the callback page lands');
  });

  test('an-off-site-returnurl-answers-400-naming-the-rule', async () => {
    // Which values break the rule is the client's site-path table; this is
    // the route refusing one, before anything is minted.
    const value = 'https://evil.test/steal';
    const leg = await authorize({ returnUrl: value });

    assert.strictEqual(leg.response.options.code, 400, `an absolute URL is refused: ${leg.response.message}`);
    assert.match(leg.response.message, /returnUrl/, `and the message names the parameter: ${leg.response.message}`);
    assert.match(leg.response.message, /\//, `and states the rule it broke: ${leg.response.message}`);
    assert.strictEqual(leg.response.message.includes(value), false, "the caller's value is not echoed back into the page's error");
    assert.strictEqual(leg.writes.length, 0, 'and nothing was minted: no session, no state');
  });

  test('status-refuses-a-returnurl-it-would-otherwise-ignore', async () => {
    const leg = await authorize({ action: 'status', returnUrl: RETURN_URL });

    assert.strictEqual(leg.response.options.code, 400, `status does not take a returnUrl: ${leg.response.message}`);
    assert.match(leg.response.message, /authorize/, 'and the message names the action that does');
    assert.strictEqual(leg.writes.length, 0, 'and nothing was written');
  });

  test('no-returnurl-means-no-returnurl-in-the-tokenize-answer', async () => {
    const leg = await authorize();

    assert.strictEqual(leg.response.options.code, undefined, `the parameter is optional: ${leg.response.message}`);

    const state = decryptState(leg.encryptedState);

    assert.strictEqual('returnUrl' in state, false, 'the state carries no returnUrl key at all');

    const tokenized = await tokenize(leg);

    assert.strictEqual(tokenized.message.success, true, 'the exchange completes as it always did');
    assert.strictEqual('returnUrl' in tokenized.message, false, 'and the answer names no destination, so the page keeps its default');
  });
});
