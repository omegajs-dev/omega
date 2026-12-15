/**
 * Test: routes/user/connections: a refresh stores its token only while the
 * record is still the one it took its lease on. A disconnect, a reconnect or a
 * deleted account while the provider is out makes the refresh drop the token
 * and answer 409, and nothing it writes brings a record or a document back.
 *
 * The routes run in a lane of the case's own (_connections-lane.js). The fixture
 * provider's refresh waits until the case lets it answer, so the disconnect lands
 * while it is out.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const postRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/post.js'));
const deleteRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/delete.js'));
const assert = require('node:assert/strict');
const { describe, test, after, applyEnv, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { connectionsLane, laneRequest } = require('../../../lib/_connections-lane.js');
const { aroundReads } = require('../../../lib/_firestore-faults.js');

const PROVIDER_ID = 'dropped-fixture';
const PROVIDER_ENV_KEY = 'DROPPED_FIXTURE';
const USER_UID = 'user-dropped';
const USER_PATH = `users/${USER_UID}`;
const ACCOUNT = 'account-one';
const OTHER_ACCOUNT = 'account-two';

// What a refresh whose record went away or was replaced answers
const CHANGED_409 = `The ${PROVIDER_ID} connection changed while it was refreshing, so the new token was not stored. Try again.`;

// The credentials the lane resolves for the fixture provider
applyEnv({
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_ID`]: 'client-id-dropped',
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_SECRET`]: 'client-secret-dropped',
});

// The provider file and the case meet here: the refresh tokens it was handed,
// whether it fails, and the promise it waits on until the case lets it answer
const CALL_STATE = '__omegaRefreshDropped';

const PROVIDER_SOURCE = [
  'export default {',
  `  provider: '${PROVIDER_ID}',`,
  "  name: 'Dropped Fixture',",
  "  urls: { authorize: 'https://provider.test/a', token: 'https://provider.test/t' },",
  '  async refresh(context) {',
  `    const state = global['${CALL_STATE}'];`,
  '    state.spent.push(context.token.refresh_token);',
  '    await state.promise;',
  "    if (state.fail) throw new Error('the provider said no');",
  "    return { access_token: `refreshed-${context.token.refresh_token}`, refresh_token: `rotated-${context.token.refresh_token}`, token_type: 'Bearer', expires_in: 3600, scope: 'identify' };",
  '  },',
  '  async revoke() {},',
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

/** A lease note as another instance would have left it, a second ago. */
function heldLease() {
  const timestampUNIX = Math.floor(Date.now() / 1000) - 1;

  return { instance: 'other-instance-dropped', timestamp: new Date(timestampUNIX * 1000).toISOString(), timestampUNIX };
}

/**
 * The lane, holding the user's document with these accounts by id, and a provider
 * whose refresh waits on `release()`.
 */
async function lane({ accounts, fail = false }) {
  const state = { spent: [], fail, ...Promise.withResolvers() };

  global[CALL_STATE] = state;

  const own = await connectionsLane({
    providers: { [PROVIDER_ID]: PROVIDER_SOURCE },
    docs: { [USER_PATH]: { auth: { uid: USER_UID }, connections: { [PROVIDER_ID]: accounts } } },
  });

  return { ...own, spent: () => state.spent, release: () => state.resolve() };
}

/** The signed-in owner, carrying what Firestore holds for them right now. */
async function owner(own) {
  return { authenticated: true, auth: { uid: USER_UID }, roles: { admin: false }, ...await own.read(USER_PATH) };
}

/** A refresh of one account, on a request of its own, answering what the route answered. */
async function refresh(own, id, user) {
  const request = laneRequest(own.omega);

  await postRoute({ ctx: request.ctx, user: user || await owner(own), data: { provider: PROVIDER_ID, action: 'refresh', id } });

  return request.answered();
}

/**
 * Start a refresh and hold it at the provider. Answers once it is there, with
 * `pending`, the refresh's own answer still to come.
 */
async function refreshAtTheProvider(t, own, id) {
  const pending = refresh(own, id);

  await t.waitFor(() => assert.strictEqual(own.spent().length, 1, 'the refresh is at the provider'), { timeout: SPAWN_TIMEOUT });

  return { pending };
}

/** The user disconnects an account, through the real delete route. */
async function disconnect(own, id) {
  const request = laneRequest(own.omega);

  await deleteRoute({ ctx: request.ctx, user: await owner(own), data: { provider: PROVIDER_ID, id } });

  assert.strictEqual(request.answered().message.success, true, `the disconnect succeeds: ${JSON.stringify(request.answered().message)}`);
}

/** The stored record of one account, or undefined. */
async function recordOf(own, id) {
  return (await own.read(USER_PATH))?.connections?.[PROVIDER_ID]?.[id];
}

describe('Connections refresh: a record that changed under the provider call', () => {
  after(() => {
    delete global[CALL_STATE];
  });

  test('a-disconnect-during-a-refresh-stays-a-disconnect-and-the-refresh-answers-409', async (t) => {
    const own = await lane({ accounts: { [ACCOUNT]: linked(ACCOUNT, 'old') } });
    const { pending } = await refreshAtTheProvider(t, own, ACCOUNT);

    await disconnect(own, ACCOUNT);
    own.release();

    const response = await pending;

    assert.strictEqual(response.options.code, 409, `the token the provider answered is dropped: ${JSON.stringify(response.message)}`);
    assert.strictEqual(response.message, CHANGED_409, 'and the answer says the connection changed while it was refreshing');
    assert.strictEqual(await recordOf(own, ACCOUNT), undefined, 'the record the user disconnected is still gone: the brand holds no live token for it');

    const retry = await refresh(own, ACCOUNT);

    assert.strictEqual(retry.options.code, 400, `the retry finds nothing to refresh: ${JSON.stringify(retry.message)}`);
    assert.strictEqual(retry.message, 'No refresh token found', 'with the existing message');
  });

  for (const fail of [false, true]) {
    test(`a-document-deleted-during-a-refresh-is-not-written-back-when-the-provider-${fail ? 'fails' : 'answers-a-token'}`, async (t) => {
      const own = await lane({ accounts: { [ACCOUNT]: linked(ACCOUNT, 'old') }, fail });
      const { pending } = await refreshAtTheProvider(t, own, ACCOUNT);

      await own.admin.firestore().doc(USER_PATH).delete();
      own.release();
      await pending;

      assert.strictEqual(await own.read(USER_PATH), undefined, 'no user document exists afterwards: neither a stored token nor a cleared note creates it again');
    });
  }

  test('a-reconnect-during-a-refresh-keeps-the-new-connections-token-and-the-refresh-answers-409', async (t) => {
    const own = await lane({ accounts: { [ACCOUNT]: linked(ACCOUNT, 'old') } });
    const { pending } = await refreshAtTheProvider(t, own, ACCOUNT);
    const reconnected = linked(ACCOUNT, 'new');

    await disconnect(own, ACCOUNT);
    // The new link as the connect writes it: the same account, its own tokens, no note
    await own.admin.firestore().doc(USER_PATH).set({ connections: { [PROVIDER_ID]: { [ACCOUNT]: reconnected } } }, { merge: true });
    own.release();

    const response = await pending;

    assert.strictEqual(response.options.code, 409, `the old refresh drops its token: ${JSON.stringify(response.message)}`);
    assert.strictEqual(response.message, CHANGED_409, 'and says why');
    assert.deepStrictEqual(await recordOf(own, ACCOUNT), reconnected, "the stored record is the new connection's, its token untouched by the old refresh");
  });

  test('a-caller-waiting-on-a-refresh-answers-409-and-stores-nothing-when-the-user-disconnects', async () => {
    const accounts = { [ACCOUNT]: { ...linked(ACCOUNT, 'old'), refreshing: heldLease() } };
    const own = await lane({ accounts });
    const user = await owner(own);
    let reads = 0;
    let disconnected;

    // The disconnect lands the instant before the waiting caller's first look at the record
    aroundReads(own.admin, {
      before: async () => {
        reads += 1;
        if (reads !== 2) return;
        await disconnect(own, ACCOUNT);
        disconnected = await own.read(USER_PATH);
      },
    });

    const response = await refresh(own, ACCOUNT, user);

    assert.strictEqual(disconnected?.connections?.[PROVIDER_ID]?.[ACCOUNT], undefined, 'the disconnect removed the record');
    assert.strictEqual(response.options.code, 409, `the waiting caller answers a conflict, not a token: ${JSON.stringify(response.message)}`);
    assert.deepStrictEqual(own.spent(), [], 'it never touched the provider');
    assert.deepStrictEqual(await own.read(USER_PATH), disconnected, 'and it stored nothing: the document is as the disconnect left it');
  });

  test('a-disconnect-during-one-accounts-refresh-leaves-the-other-account-of-the-provider-untouched', async (t) => {
    const other = linked(OTHER_ACCOUNT, 'other');
    const own = await lane({ accounts: { [ACCOUNT]: linked(ACCOUNT, 'old'), [OTHER_ACCOUNT]: other } });
    const { pending } = await refreshAtTheProvider(t, own, ACCOUNT);

    await disconnect(own, ACCOUNT);
    own.release();
    await pending;

    assert.strictEqual(await recordOf(own, ACCOUNT), undefined, 'the disconnected account stays gone');
    assert.deepStrictEqual(await recordOf(own, OTHER_ACCOUNT), other, "and the other account's record is exactly as it was");
  });
});
