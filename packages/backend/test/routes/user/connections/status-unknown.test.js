/**
 * Test: routes/user/connections status: only a provider's clear refusal removes
 * a link. A `status` step answering `disconnected` removes the record, and only
 * while it still holds the token that was checked; a step that throws or answers
 * `error` leaves the record as it is, answers `error` and logs one line naming
 * the provider, never a token.
 *
 * The route runs in a lane of the case's own (_connections-lane.js). Each linked
 * account's check is a function the case hands the fixture provider, keyed by the
 * account's access token: a word, or a real fetch to a loopback server that fails.
 */
const http = require('node:http');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const getRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/get.js'));
const { validate } = require('../../../../dist/omega/helpers/schema.js');
const assert = require('node:assert/strict');
const { describe, test, after, applyEnv, freePort, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { connectionsLane } = require('../../../lib/_connections-lane.js');
const { stamp } = require('../../../lib/_webhook-harness.js');

const PROVIDER_ID = 'status-fixture';
const PROVIDER_ENV_KEY = 'STATUS_FIXTURE';
const USER_UID = 'user-status';
const USER_PATH = `users/${USER_UID}`;
const ACCOUNT = 'account-one';
const OTHER_ACCOUNT = 'account-two';

// The route's input as the pipeline resolves it, so `removeInvalidTokens` takes the schema's own default
const REQUEST_PARTS = { user: null, body: {}, query: {}, path: '', method: 'GET', headers: {}, geolocation: {} };
const GET_DECLARATION = loadHandler(require.resolve('../../../../dist/omega/schemas/user/connections/get.js'))(REQUEST_PARTS);

// The credentials the lane resolves for the fixture provider
applyEnv({
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_ID`]: 'client-id-status',
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_SECRET`]: 'client-secret-status',
});

// The provider file and the case meet here: each account's check by access token,
// the tokens checked, the messages thrown, and the promise a held check waits on
const CALL_STATE = '__omegaStatusUnknown';

const PROVIDER_SOURCE = [
  'export default {',
  `  provider: '${PROVIDER_ID}',`,
  "  name: 'Status Fixture',",
  "  urls: { authorize: 'https://provider.test/a', token: 'https://provider.test/t' },",
  '  async status(context) {',
  `    const state = global['${CALL_STATE}'];`,
  '    state.checked.push(context.token.access_token);',
  '    await state.promise;',
  '    try {',
  '      return await state.checks[context.token.access_token]();',
  '    } catch (error) {',
  '      state.thrown.push(error.message);',
  '      throw error;',
  '    }',
  '  },',
  "  async identity() { return { id: 'account-one' }; },",
  '};',
].join('\n');

/** One linked account, its tokens named by `tag`. */
function linked(id, tag) {
  return {
    type: 'oauth2',
    token: { access_token: `access-${tag}`, refresh_token: `refresh-${tag}`, token_type: 'Bearer', expires_in: 3600, scope: 'identify' },
    identity: { id, name: `Account ${id}` },
    updated: { timestamp: '2026-01-01T00:00:00.000Z', timestampUNIX: 1767225600 },
  };
}

/**
 * The lane, holding the user's document with these accounts by id. `checks` answers
 * each account's check by its access token; with `held`, every check waits on `release()`.
 */
async function lane({ accounts, checks, held = false }) {
  const state = { checks, checked: [], thrown: [], ...Promise.withResolvers() };

  if (!held) state.resolve();
  global[CALL_STATE] = state;

  const own = await connectionsLane({
    providers: { [PROVIDER_ID]: PROVIDER_SOURCE },
    docs: { [USER_PATH]: { auth: { uid: USER_UID }, connections: { [PROVIDER_ID]: accounts } } },
  });

  return { ...own, state, release: () => state.resolve() };
}

/** The status of one account (or of every account with no `id`), as the signed-in owner, `removeInvalidTokens` at its default. */
async function status(own, id) {
  const user = { authenticated: true, auth: { uid: USER_UID }, roles: { admin: false }, ...await own.read(USER_PATH) };

  const data = validate(GET_DECLARATION, { provider: PROVIDER_ID, action: 'status', ...(id ? { id } : {}) }).data;

  await getRoute({ ctx: own.ctx, user, data });

  return own.answered();
}

/** The stored record of one account, or undefined. */
async function recordOf(own, id) {
  return (await own.read(USER_PATH))?.connections?.[PROVIDER_ID]?.[id];
}

/** A loopback server answering each request's response with `handle`, closed when the case ends. */
async function loopback(t, handle) {
  const server = http.createServer((request, response) => handle(response));

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  return `http://127.0.0.1:${server.address().port}/`;
}

// The three ways a provider is out of reach, each a real call that throws
const OUT_OF_REACH = {
  async 'a-timeout'(t) {
    const controller = new AbortController();
    // The call's own timer fires the instant the provider has the request and has not answered
    const url = await loopback(t, () => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')));

    return () => fetch(url, { signal: controller.signal });
  },
  async 'a-refused-connection'() {
    const url = `http://127.0.0.1:${await freePort()}/`;

    return () => fetch(url);
  },
  async 'a-500'(t) {
    const url = await loopback(t, (res) => res.writeHead(500).end());

    return async () => {
      const response = await fetch(url);

      if (!response.ok) throw new Error(`the provider answered ${response.status}`);
      return 'connected';
    };
  },
};

describe('Connections status: only a clear refusal removes a link', () => {
  after(() => {
    delete global[CALL_STATE];
  });

  test('a-disconnected-answer-leaves-a-record-a-refresh-stored-a-new-token-on-meanwhile', async (t) => {
    const own = await lane({ accounts: { [ACCOUNT]: linked(ACCOUNT, 'old') }, checks: { 'access-old': async () => 'disconnected' }, held: true });
    const refreshed = { ...linked(ACCOUNT, 'new'), updated: { timestamp: '2026-01-02T00:00:00.000Z', timestampUNIX: 1767312000 } };
    const pending = status(own, ACCOUNT);

    await t.waitFor(() => assert.deepStrictEqual(own.state.checked, ['access-old'], 'the old token is at the provider'), { timeout: SPAWN_TIMEOUT });
    // A refresh lands while the check is out: the new token, its stamp, no note
    await own.admin.firestore().doc(USER_PATH).set({ connections: { [PROVIDER_ID]: { [ACCOUNT]: refreshed } } }, { merge: true });
    own.release();
    await pending;

    assert.deepStrictEqual(await recordOf(own, ACCOUNT), refreshed, 'the refused token is not the stored one any more, so the record and its new token stay');
  });

  test('a-disconnected-answer-on-an-unchanged-record-removes-it', async () => {
    const own = await lane({ accounts: { [ACCOUNT]: linked(ACCOUNT, 'old') }, checks: { 'access-old': async () => 'disconnected' } });
    const response = await status(own, ACCOUNT);

    assert.strictEqual(response.message.status, 'disconnected', `the provider's refusal is answered: ${JSON.stringify(response.message)}`);
    assert.strictEqual(await recordOf(own, ACCOUNT), undefined, 'and the dead link is removed');
  });

  test('a-disconnected-answer-leaves-a-record-whose-refresh-lease-is-still-in-force', async () => {
    const nowUNIX = Math.floor(Date.now() / 1000);
    const leased = { ...linked(ACCOUNT, 'old'), refreshing: { instance: 'another-instance', ...stamp(nowUNIX) } };
    const own = await lane({ accounts: { [ACCOUNT]: leased }, checks: { 'access-old': async () => 'disconnected' } });
    const response = await status(own, ACCOUNT);

    assert.strictEqual(response.message.status, 'disconnected', `the provider's refusal is answered: ${JSON.stringify(response.message)}`);
    assert.deepStrictEqual(await recordOf(own, ACCOUNT), leased, 'a refresh is in flight and may store a good token, so the record stays');
  });

  test('a-status-step-that-throws-leaves-the-record-answers-error-and-logs-the-provider', async (t) => {
    for (const [flavor, outOfReach] of Object.entries(OUT_OF_REACH)) {
      const account = linked(ACCOUNT, 'old');
      const own = await lane({ accounts: { [ACCOUNT]: account }, checks: { 'access-old': await outOfReach(t) } });
      const response = await status(own, ACCOUNT);
      const [thrown] = own.state.thrown;

      assert.ok(thrown, `${flavor}: the step threw`);
      assert.strictEqual(response.message.status, 'error', `${flavor}: the state is not known, so the answer is error: ${JSON.stringify(response.message)}`);
      assert.deepStrictEqual(await recordOf(own, ACCOUNT), account, `${flavor}: the record stays, though removeInvalidTokens is at its default`);

      const named = own.logs.filter((line) => line.includes(PROVIDER_ID) && line.includes(thrown));

      assert.strictEqual(named.length, 1, `${flavor}: one line names the provider and the message: ${JSON.stringify(own.logs)}`);
      assert.deepStrictEqual(own.logs.filter((line) => line.includes('access-old') || line.includes('refresh-old')), [], `${flavor}: and no line carries a token`);
    }
  });

  test('a-status-step-answering-error-leaves-the-record', async () => {
    const account = linked(ACCOUNT, 'old');
    const own = await lane({ accounts: { [ACCOUNT]: account }, checks: { 'access-old': async () => 'error' } });
    const response = await status(own, ACCOUNT);

    assert.strictEqual(response.message.status, 'error', `the answer is error: ${JSON.stringify(response.message)}`);
    assert.deepStrictEqual(await recordOf(own, ACCOUNT), account, 'and the record stays');
  });

  test('of-two-accounts-only-the-refused-one-is-removed-and-the-list-answers-each-state', async () => {
    const unreachable = linked(ACCOUNT, 'unreachable');
    const own = await lane({
      accounts: { [ACCOUNT]: unreachable, [OTHER_ACCOUNT]: linked(OTHER_ACCOUNT, 'refused') },
      checks: {
        'access-unreachable': async () => { throw new Error('the provider is down'); },
        'access-refused': async () => 'disconnected',
      },
    });
    const response = await status(own);
    const states = Object.fromEntries((response.message.connections || []).map((entry) => [entry.id, entry.status]));

    assert.deepStrictEqual(states, { [ACCOUNT]: 'error', [OTHER_ACCOUNT]: 'disconnected' }, `the list answers each account's own state: ${JSON.stringify(response.message)}`);
    assert.deepStrictEqual(await recordOf(own, ACCOUNT), unreachable, 'the account whose check threw stays');
    assert.strictEqual(await recordOf(own, OTHER_ACCOUNT), undefined, 'and only the refused one is removed');
  });
});
