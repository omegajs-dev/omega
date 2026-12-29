/**
 * Test: routes/user/connections, a service the brand set no client id for.
 *
 * Trading a code and refreshing stop with one refusal naming the service, before the
 * service is called, and removing a connection still works. A public client, an id
 * with no secret, connects and refreshes as any other.
 *
 * The routes are called directly in a lane of the case's own (_connections-lane.js),
 * whose provider's steps are overrides that record their calls.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const authorizeRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/authorize/get.js'));
const postRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/post.js'));
const refreshRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/refresh/post.js'));
const deleteRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/delete.js'));
const { encryptState } = require('../../../../dist/omega/routes/user/connections/_state.js');
const assert = require('node:assert/strict');
const { describe, test, after, applyEnv } = require('@omega.js/backend/test');
const { connectionsLane } = require('../../../lib/_connections-lane.js');

const NO_CLIENT_ID = 'no-client-id-fixture';
const PUBLIC_CLIENT = 'public-client-fixture';
const USER_UID = 'user-client-id';
const USER_PATH = `users/${USER_UID}`;
const ACCOUNT = 'account-one';

// The refusal `authorize` gives for the same service
const REFUSAL = { message: `Missing client_id for ${NO_CLIENT_ID} provider`, code: 500 };

// The one credential of the two services: a public client has an id and no secret
applyEnv({ CONNECTIONS_PUBLIC_CLIENT_FIXTURE_CLIENT_ID: 'public-client-id' });

// The provider module is loaded from a file, so its steps report through a
// global the cases read and each lane resets.
const CALL_STATE = '__omegaConnectionsClientId';

const record = (step) => `global['${CALL_STATE}'].push('${step}');`;

const token = (tag) => ({ access_token: `access-${tag}`, refresh_token: `refresh-${tag}`, token_type: 'Bearer', expires_in: 3600, scope: 'identify' });

/** The provider's file: every step that calls the service is an override recording itself. */
const providerSource = (provider) => [
  'export default {',
  `  provider: '${provider}',`,
  "  name: 'Client Id Fixture',",
  "  urls: { authorize: 'https://provider.test/a', token: 'https://provider.test/t' },",
  `  async exchange() { ${record('exchange')} return ${JSON.stringify(token('traded'))}; },`,
  `  async refresh() { ${record('refresh')} return ${JSON.stringify(token('refreshed'))}; },`,
  `  async revoke() { ${record('revoke')} },`,
  `  async identity() { return { id: '${ACCOUNT}' }; },`,
  '};',
].join('\n');

/** The user's saved connection to <provider>, as a finished connect leaves it. */
const savedConnection = (provider) => ({
  [provider]: {
    [ACCOUNT]: {
      type: 'oauth2',
      token: token('saved'),
      identity: { id: ACCOUNT },
      updated: { timestamp: '2026-01-01T00:00:00.000Z', timestampUNIX: 1767225600 },
    },
  },
});

/** The lane with <provider>'s file and <docs>, and `steps()`, the calls the service got. */
async function lane(provider, docs) {
  const steps = [];

  global[CALL_STATE] = steps;

  return { ...await connectionsLane({ people: [USER_UID], providers: { [provider]: providerSource(provider) }, docs }), steps: () => steps };
}

/** The signed-in user, holding <connections>. */
const caller = (connections = {}) => ({ authenticated: true, auth: { uid: USER_UID }, roles: { admin: false }, connections });

/** A code the service sent the user back with, traded in a lane of its own. */
async function trade(provider) {
  const own = await lane(provider, { [`usage/${USER_UID}`]: { connections: { [provider]: { csrf: 'csrf-one', verifier: null, createdAt: Date.now() } } } });
  const encryptedState = encryptState({ provider, uid: USER_UID, csrf: 'csrf-one', ts: Date.now() });

  await postRoute({ ctx: own.ctx, user: caller(), data: { code: 'auth-code', encryptedState } });

  return own;
}

/** The user's saved connection, refreshed in a lane of its own. */
async function refresh(provider) {
  const connections = savedConnection(provider);
  const own = await lane(provider, { [USER_PATH]: { connections } });

  await refreshRoute({ ctx: own.ctx, user: caller(connections), data: { provider } });

  return own;
}

/** What the route answered: its message, and the code of a refusal. */
function answerOf(own) {
  const { message, options } = own.answered();

  return { message, code: options.code };
}

/** The access token the user's document holds for <provider>. */
async function storedToken(own, provider) {
  return (await own.read(USER_PATH))?.connections?.[provider]?.[ACCOUNT]?.token.access_token;
}

describe('Connections: a service with no client id set', () => {
  after(() => {
    delete global[CALL_STATE];
  });

  test('a-code-is-not-traded-and-the-answer-names-the-service', async () => {
    const own = await trade(NO_CLIENT_ID);

    assert.deepStrictEqual(answerOf(own), REFUSAL);
    assert.deepStrictEqual(own.steps(), [], 'the service gets no request');
    assert.strictEqual(await own.read(USER_PATH), undefined, 'and no connection is recorded');
  });

  test('a-saved-connection-is-not-refreshed-and-stays-as-it-was', async () => {
    const own = await refresh(NO_CLIENT_ID);

    assert.deepStrictEqual(answerOf(own), REFUSAL);
    assert.deepStrictEqual(own.steps(), [], 'the service gets no request');
    assert.deepStrictEqual(await own.changed(), [], 'and the saved connection has not changed, a refresh note included');
  });

  test('a-connect-that-begins-is-noted-under-its-person-as-owner', async () => {
    const own = await lane(PUBLIC_CLIENT, {});

    await authorizeRoute({ ctx: own.ctx, user: caller(), data: { provider: PUBLIC_CLIENT, redirect: false } });

    assert.strictEqual(answerOf(own).code, undefined, `the connect begins: ${JSON.stringify(answerOf(own))}`);
    assert.strictEqual((await own.read(`usage/${USER_UID}`)).owner, USER_UID);
  });

  test('a-public-client-trades-a-code-and-refreshes-with-no-secret', async () => {
    const traded = await trade(PUBLIC_CLIENT);

    assert.strictEqual(answerOf(traded).code, undefined, `the trade is not refused: ${JSON.stringify(answerOf(traded))}`);
    assert.deepStrictEqual(traded.steps(), ['exchange']);
    assert.strictEqual(await storedToken(traded, PUBLIC_CLIENT), 'access-traded');

    const refreshed = await refresh(PUBLIC_CLIENT);

    assert.strictEqual(answerOf(refreshed).code, undefined, `the refresh is not refused: ${JSON.stringify(answerOf(refreshed))}`);
    assert.deepStrictEqual(refreshed.steps(), ['refresh']);
    assert.strictEqual(await storedToken(refreshed, PUBLIC_CLIENT), 'access-refreshed');
  });

  test('a-connection-is-still-removed', async () => {
    const connections = savedConnection(NO_CLIENT_ID);
    const own = await lane(NO_CLIENT_ID, { [USER_PATH]: { connections } });

    await deleteRoute({ ctx: own.ctx, user: caller(connections), data: { provider: NO_CLIENT_ID } });

    assert.strictEqual(answerOf(own).code, undefined, `the removal is not refused: ${JSON.stringify(answerOf(own))}`);
    assert.deepStrictEqual((await own.read(USER_PATH)).connections, { [NO_CLIENT_ID]: {} });
  });
});
