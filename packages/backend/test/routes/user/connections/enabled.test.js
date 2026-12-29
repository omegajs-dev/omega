/**
 * Test: routes/user/connections, a provider the brand turned off.
 *
 * With `connections.<provider>.enabled` false, the whole entry `false` or `null`, or
 * the whole section `null`, starting a connect, making it and refreshing it answer one
 * 400 naming that key and run no grant step, while the read and the delete still answer,
 * so a user can remove the connection.
 *
 * The routes are called directly in a lane of the case's own (_connections-lane.js),
 * whose provider's steps are overrides that record their calls.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const getRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/get.js'));
const authorizeRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/authorize/get.js'));
const postRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/post.js'));
const refreshRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/refresh/post.js'));
const deleteRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/delete.js'));
const { encryptState } = require('../../../../dist/omega/routes/user/connections/_state.js');
const assert = require('node:assert/strict');
const { describe, test, after, applyEnv } = require('@omega.js/backend/test');
const { connectionsLane } = require('../../../lib/_connections-lane.js');

const PROVIDER_ID = 'enabled-fixture-1071';
const PROVIDER_ENV_KEY = 'ENABLED_FIXTURE_1071';
const USER_UID = 'user-1071';

// The provider module is loaded from a file, so its steps report through a
// global the cases read and reset.
const CALL_STATE = '__omegaConnectionsEnabled1071';

// The credentials the lane resolves for the fixture provider.
applyEnv({
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_ID`]: 'client-id-1071',
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_SECRET`]: 'client-secret-1071',
});

const record = (step) => `(global['${CALL_STATE}'] = global['${CALL_STATE}'] || []).push('${step}');`;

// Every network step is an override that records itself, so "no step ran" is a
// count and the lane needs no authorization server behind it.
const PROVIDER_SOURCE = [
  'export default {',
  `  provider: '${PROVIDER_ID}',`,
  "  name: 'Enabled Fixture',",
  "  urls: { authorize: 'https://provider.test/a', token: 'https://provider.test/t' },",
  `  authorize() { ${record('authorize')} return 'https://provider.test/a?state=x'; },`,
  `  async exchange() { ${record('exchange')} return { access_token: 'access-1071', refresh_token: 'refresh-1071', token_type: 'Bearer', expires_in: 3600, scope: 'identify' }; },`,
  `  async refresh() { ${record('refresh')} return { access_token: 'refreshed-1071', refresh_token: 'refresh-1071', token_type: 'Bearer', expires_in: 3600, scope: 'identify' }; },`,
  `  async revoke() { ${record('revoke')} },`,
  `  async identity() { ${record('identity')} return { id: 'fixture-user-1071' }; },`,
  '};',
].join('\n');

/** The steps the provider ran since the last reset, in order. */
function stepsRun() {
  return global[CALL_STATE] || [];
}

function resetSteps() {
  global[CALL_STATE] = [];
}

// The one linked account, keyed by the identity id the fixture provider answers
const IDENTITY_ID = 'fixture-user-1071';

/** The stored connection record a status, a refresh or a delete acts on. */
function storedConnections() {
  return {
    [PROVIDER_ID]: {
      [IDENTITY_ID]: {
        type: 'oauth2',
        token: { access_token: 'access-old', refresh_token: 'refresh-1071' },
        identity: { id: IDENTITY_ID },
      },
    },
  };
}

// The `connections` section, in each way a brand writes the provider off, and on.
const OFF = [{ [PROVIDER_ID]: { enabled: false } }, { [PROVIDER_ID]: false }, { [PROVIDER_ID]: null }, null];
const ON = { [PROVIDER_ID]: { enabled: true } };

/** The lane, wired with the config's `connections` section. */
function lane(connections, docs) {
  resetSteps();

  return connectionsLane({
    people: [USER_UID],
    providers: { [PROVIDER_ID]: PROVIDER_SOURCE },
    docs,
    config: { brand: { name: 'Test Brand' }, connections },
  });
}

function userFor(connected) {
  return {
    authenticated: true,
    auth: { uid: USER_UID },
    roles: { admin: false },
    ...(connected ? { connections: storedConnections() } : {}),
  };
}

/** The tokenize input and the usage document its valid state matches. */
function tokenizeInput() {
  return {
    docs: { [`usage/${USER_UID}`]: { connections: { [PROVIDER_ID]: { csrf: 'csrf-1071', verifier: null, createdAt: Date.now() } } } },
    data: {
      code: 'auth-code-1071',
      encryptedState: encryptState({ provider: PROVIDER_ID, uid: USER_UID, csrf: 'csrf-1071', ts: Date.now() }),
    },
  };
}

/** A refusal is a 400 naming the config key that turns the provider on. */
function assertRefused(response) {
  const message = typeof response.message === 'string' ? response.message : JSON.stringify(response.message);

  assert.strictEqual(response.options.code, 400, `the refusal is a 400: ${message}`);
  assert.strictEqual(message.includes(`connections.${PROVIDER_ID}.enabled`), true, `the message names the key that turns it on: ${message}`);

  return message;
}

/** Each route that refuses run once with the section `connections`, answering its last response. */
async function refusedResponses(connections) {
  const authorizeLane = await lane(connections);

  await authorizeRoute({
    ctx: authorizeLane.ctx,
    user: userFor(false),
    data: { provider: PROVIDER_ID, redirect: false },
  });

  const { docs, data } = tokenizeInput();
  const tokenizeLane = await lane(connections, docs);

  await postRoute({ ctx: tokenizeLane.ctx, user: userFor(false), data });

  const refreshLane = await lane(connections, { [`users/${USER_UID}`]: { connections: storedConnections() } });

  await refreshRoute({
    ctx: refreshLane.ctx,
    user: userFor(true),
    data: { provider: PROVIDER_ID },
  });

  return [authorizeLane, tokenizeLane, refreshLane].map((entry) => entry.answered());
}

describe('Connections: a provider the brand turned off', () => {
  after(() => {
    delete global[CALL_STATE];
  });

  test('authorize-refuses-an-off-provider-and-returns-no-url', async () => {
    for (const connections of OFF) {
      const { ctx, answered, redirects } = await lane(connections);

      await authorizeRoute({
        ctx,
        user: userFor(false),
        data: { provider: PROVIDER_ID, redirect: false },
      });

      const response = answered();

      assertRefused(response);
      assert.strictEqual(response.message?.url, undefined, 'no authorization URL comes back');
      assert.strictEqual(redirects.length, 0, 'and nobody is redirected to one');
      assert.deepStrictEqual(stepsRun(), [], 'the authorize step never ran');
    }
  });

  test('tokenize-refuses-an-off-provider-before-any-exchange', async () => {
    for (const connections of OFF) {
      const { docs, data } = tokenizeInput();
      const { ctx, changed, answered } = await lane(connections, docs);

      await postRoute({ ctx, user: userFor(false), data });

      assertRefused(answered());
      assert.deepStrictEqual(stepsRun(), [], 'no token exchange was attempted');
      assert.deepStrictEqual(await changed(), [], 'and no connection was recorded');
    }
  });

  test('refresh-refuses-an-off-provider-and-calls-no-refresh', async () => {
    for (const connections of OFF) {
      const { ctx, changed, answered } = await lane(connections, { [`users/${USER_UID}`]: { connections: storedConnections() } });

      await refreshRoute({
        ctx,
        user: userFor(true),
        data: { provider: PROVIDER_ID },
      });

      assertRefused(answered());
      assert.deepStrictEqual(stepsRun(), [], 'no refresh call reached the provider');
      assert.deepStrictEqual(await changed(), [], 'and no token was stored');
    }
  });

  test('the-refused-actions-answer-one-and-the-same-error-however-the-brand-wrote-it-off', async () => {
    const messages = [];

    for (const connections of OFF) {
      messages.push(...(await refusedResponses(connections)).map((response) => assertRefused(response)));
    }

    assert.deepStrictEqual(messages, messages.map(() => messages[0]), 'authorize, tokenize and refresh all answer the one message');
  });

  test('status-still-answers-for-an-off-provider', async () => {
    for (const connections of OFF) {
      const { ctx, answered } = await lane(connections);

      await getRoute({ ctx, user: userFor(true), data: { provider: PROVIDER_ID } });

      const response = answered();

      assert.strictEqual(response.options.code, undefined, `status is not refused: ${JSON.stringify(response.message)}`);
      assert.strictEqual(response.message.status, 'connected', 'and it reads the stored record');
    }
  });

  test('delete-still-removes-an-off-providers-connection', async () => {
    for (const connections of OFF) {
      const other = { 'other-provider': storedConnections()[PROVIDER_ID] };
      const { ctx, read, answered } = await lane(connections, { [`users/${USER_UID}`]: { connections: { ...storedConnections(), ...other } } });

      await deleteRoute({
        ctx,
        user: userFor(true),
        data: { provider: PROVIDER_ID },
      });

      const response = answered();

      assert.strictEqual(response.options.code, undefined, `delete is not refused: ${JSON.stringify(response.message)}`);
      assert.strictEqual(response.message.success, true, 'the disconnect succeeds');

      const { connections: kept } = await read(`users/${USER_UID}`);

      assert.deepStrictEqual(kept, { [PROVIDER_ID]: {}, ...other }, "the one account's record is gone, and nothing else");
    }
  });

  test('authorize-sends-a-browser-on-to-the-provider-unless-it-asks-for-the-address-alone', async () => {
    const { ctx, redirects } = await lane(ON);

    await authorizeRoute({ ctx, user: userFor(false), data: { provider: PROVIDER_ID, redirect: true } });

    assert.deepStrictEqual(redirects, ['https://provider.test/a?state=x']);
  });

  test('authorize-tokenize-and-refresh-run-when-the-provider-is-on', async () => {
    const authorizeLane = await lane(ON);

    await authorizeRoute({
      ctx: authorizeLane.ctx,
      user: userFor(false),
      data: { provider: PROVIDER_ID, redirect: false },
    });

    const authorized = authorizeLane.answered();

    assert.strictEqual(authorized.options.code, undefined, `authorize is not refused: ${JSON.stringify(authorized.message)}`);
    assert.strictEqual(authorized.message.url, 'https://provider.test/a?state=x', "the provider's authorization URL comes back");

    const { docs, data } = tokenizeInput();
    const tokenizeLane = await lane(ON, docs);

    await postRoute({ ctx: tokenizeLane.ctx, user: userFor(false), data });

    const tokenized = tokenizeLane.answered();

    assert.strictEqual(tokenized.options.code, undefined, `tokenize is not refused: ${JSON.stringify(tokenized.message)}`);
    assert.strictEqual(stepsRun().includes('exchange'), true, 'and the exchange ran');

    const refreshLane = await lane(ON, { [`users/${USER_UID}`]: { connections: storedConnections() } });

    await refreshRoute({
      ctx: refreshLane.ctx,
      user: userFor(true),
      data: { provider: PROVIDER_ID },
    });

    const refreshed = refreshLane.answered();

    assert.strictEqual(refreshed.options.code, undefined, `refresh is not refused: ${JSON.stringify(refreshed.message)}`);
    assert.deepStrictEqual(stepsRun(), ['refresh'], 'and the refresh reached the provider once');
  });
});
