/**
 * Test: routes/user/connections, several accounts of one provider.
 *
 * Accounts sit at `connections.<provider>.<identityId>`, capped by
 * `connections.<provider>.max` (default 1); the read, the refresh and the
 * disconnect take `provider` plus `id`, and `id` may be left out when the
 * user holds exactly one account of that provider.
 *
 * The routes are called directly in a lane of the case's own (_connections-lane.js),
 * and a case reads the stored document, whatever write form the route used. The
 * fixture provider is named `google`, and its steps record their calls.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const getRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/get.js'));
const postRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/post.js'));
const refreshRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/refresh/post.js'));
const deleteRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/delete.js'));
const { encryptState } = require('../../../../dist/omega/routes/user/connections/_state.js');
const assert = require('node:assert/strict');
const { describe, test, after, applyEnv } = require('@omega.js/backend/test');
const { connectionsLane } = require('../../../lib/_connections-lane.js');
const { stamp } = require('../../../lib/_webhook-harness.js');

// No code is traded for a service with no client id
applyEnv({ CONNECTIONS_GOOGLE_CLIENT_ID: 'client-id-max' });

// The brand's own provider dir is searched first, so this fixture stands in for
// the packaged Google module and every message names `google`
const PROVIDER_ID = 'google';
const USER_UID = 'user-max-owner';
const OTHER_UID = 'user-max-other';

const CALL_STATE = '__omegaConnectionsMax';

const record = (step) => `(global['${CALL_STATE}'] = global['${CALL_STATE}'] || []).push(${step});`;

// The code a tokenize carries names the identity it grants (`sub-alpha`, or
// `sub-alpha#again` for a second grant of the same account), so one fixture
// serves every identity a case needs
const PROVIDER_SOURCE = [
  "const NAMES = { 'sub-alpha': 'Alpha Channel', 'sub-beta': 'Beta Channel' };",
  'export default {',
  `  provider: '${PROVIDER_ID}',`,
  "  name: 'Google',",
  "  urls: { authorize: 'https://provider.test/a', token: 'https://provider.test/t' },",
  "  authorize() { return 'https://provider.test/a?state=x'; },",
  "  async exchange(context) { return { access_token: `access-${context.code}`, refresh_token: `refresh-${context.code}`, token_type: 'Bearer', expires_in: 3600, scope: 'openid email' }; },",
  `  async refresh(context) { ${record('`refresh:${context.token.refresh_token}`')} return { access_token: \`refreshed-\${context.token.refresh_token}\`, refresh_token: context.token.refresh_token, token_type: 'Bearer', expires_in: 3600, scope: 'openid email' }; },`,
  `  async revoke(context) { ${record('`revoke:${context.token.access_token}`')} },`,
  "  async identity(context) { const id = context.token.access_token.slice('access-'.length).split('#')[0]; return { id, name: NAMES[id] }; },",
  '};',
].join('\n');

/** The steps the provider ran since the last reset, in order. */
function stepsRun() {
  return global[CALL_STATE] || [];
}

// ============================================================================
// The lane
// ============================================================================

/** One stored account, as tokenize writes it. */
function linkedAccount(id, name) {
  return {
    type: 'oauth2',
    token: { access_token: `access-old-${id}`, refresh_token: `refresh-old-${id}`, token_type: 'Bearer', expires_in: 3600, scope: 'openid email' },
    identity: { id, name },
    updated: stamp(100),
  };
}

const ALPHA = () => linkedAccount('sub-alpha', 'Alpha Channel');
const BETA = () => linkedAccount('sub-beta', 'Beta Channel');

// The birth stamp a user document carries; no connections write may touch it
const CREATED = stamp(50);

/** The lane, holding the owner's document with these accounts. With `noDoc`, the user has no document yet. */
function lane({ max, accounts = [], docs = {}, noDoc = false } = {}) {
  const providerConnections = Object.fromEntries(accounts.map((account) => [account.identity.id, account]));

  global[CALL_STATE] = [];

  return connectionsLane({
    people: [USER_UID],
    providers: { [PROVIDER_ID]: PROVIDER_SOURCE },
    docs: {
      ...(noDoc ? {} : {
        [`users/${USER_UID}`]: {
          auth: { uid: USER_UID },
          metadata: { created: CREATED },
          ...(accounts.length ? { connections: { [PROVIDER_ID]: providerConnections } } : {}),
        },
      }),
      ...docs,
    },
    config: {
      brand: { name: 'Test Brand' },
      connections: { [PROVIDER_ID]: { enabled: true, ...(max === undefined ? {} : { max }) } },
    },
  });
}

/** The signed-in owner, carrying what Firestore holds for them right now. */
async function owner(wired) {
  return {
    authenticated: true,
    auth: { uid: USER_UID },
    roles: { admin: false },
    ...await wired.read(`users/${USER_UID}`),
  };
}

/** The owner's stored accounts of the provider, keyed by identity id. */
async function storedAccounts(wired) {
  return ((await wired.read(`users/${USER_UID}`) || {}).connections || {})[PROVIDER_ID] || {};
}

/** One tokenize leg, its session minted first exactly as authorize would. */
async function tokenize(wired, code) {
  await wired.admin.firestore().doc(`usage/${USER_UID}`).set({
    connections: { [PROVIDER_ID]: { csrf: 'csrf-max', verifier: null, createdAt: Date.now() } },
  }, { merge: true });

  await postRoute({
    ctx: wired.ctx,
    user: {},
    data: {
      code,
      encryptedState: encryptState({ provider: PROVIDER_ID, uid: USER_UID, csrf: 'csrf-max', ts: Date.now() }),
    },
  });

  return wired.answered();
}

function messageOf(response) {
  return typeof response.message === 'string' ? response.message : JSON.stringify(response.message);
}

function assertServed(response, what) {
  assert.strictEqual(response.options.code, undefined, `${what} is served: ${messageOf(response)}`);
}

describe('Connections: several accounts of one provider', () => {
  after(() => {
    delete global[CALL_STATE];
  });

  test('a-new-identity-past-the-default-max-of-1-is-refused-and-nothing-changes', async () => {
    const wired = await lane({ accounts: [ALPHA()] });
    const before = await storedAccounts(wired);

    const response = await tokenize(wired, 'sub-beta');

    assert.strictEqual(response.options.code, 400, `the refusal is a 400: ${messageOf(response)}`);
    assert.strictEqual(response.message, 'Connection limit reached for google: connections.google.max is 1.', 'it names the key that raises the cap, and its value');
    assert.deepStrictEqual(await storedAccounts(wired), before, 'the stored account is exactly as it was');
  });

  test('with-max-2-two-identities-are-stored-under-their-ids-with-their-own-tokens', async () => {
    const wired = await lane({ max: 2 });

    assertServed(await tokenize(wired, 'sub-alpha'), 'the first tokenize');
    assertServed(await tokenize(wired, 'sub-beta'), 'the second tokenize');

    const accounts = await storedAccounts(wired);

    assert.deepStrictEqual(Object.keys(accounts).sort(), ['sub-alpha', 'sub-beta'], 'each account sits under its identity id, and nothing else sits beside them');
    assert.strictEqual(accounts['sub-alpha'].token.access_token, 'access-sub-alpha', 'the first keeps its own token');
    assert.strictEqual(accounts['sub-beta'].token.access_token, 'access-sub-beta', 'the second has its own');
    assert.strictEqual(accounts['sub-alpha'].identity.id, 'sub-alpha', 'each record carries its identity');
    assert.strictEqual(accounts['sub-beta'].identity.id, 'sub-beta');
    assert.strictEqual(accounts['sub-beta'].type, 'oauth2', 'and the record shape is unchanged one level down');
    assert.deepStrictEqual((await wired.read(`users/${USER_UID}`)).metadata.created, CREATED, "the document's birth stamp survives both writes");
  });

  test('the-same-identity-reconnecting-replaces-its-own-record-and-the-count-stays', async () => {
    const wired = await lane({ accounts: [{ ...ALPHA(), stale: 'from-the-older-grant' }] });

    assertServed(await tokenize(wired, 'sub-alpha#again'), 'a reconnect of a linked account at max 1');

    const accounts = await storedAccounts(wired);

    assert.deepStrictEqual(Object.keys(accounts), ['sub-alpha'], 'still one account');
    assert.strictEqual(accounts['sub-alpha'].token.access_token, 'access-sub-alpha#again', 'its record holds the new grant');
    assert.strictEqual(accounts['sub-alpha'].token.refresh_token, 'refresh-sub-alpha#again', 'and the old token is gone');
    assert.strictEqual('stale' in accounts['sub-alpha'], false, 'the record is replaced whole: no field of the older grant is left');
    assert.deepStrictEqual((await wired.read(`users/${USER_UID}`)).metadata.created, CREATED, "and the document's birth stamp survives the reconnect");
  });

  test('a-user-with-no-document-yet-gets-the-one-every-person-has-holding-the-account', async () => {
    const wired = await lane({ noDoc: true });

    assertServed(await tokenize(wired, 'sub-alpha'), 'a tokenize for a user with no document');

    const { metadata, owner: ownedBy, auth, api, connections } = await wired.read(`users/${USER_UID}`);

    assert.deepStrictEqual([ownedBy, auth?.uid, auth?.disabled], [USER_UID, USER_UID, false], 'whose it is, and that the account is on');
    assert.ok(api?.privateKey, 'with an API key of its own');
    assert.deepStrictEqual(connections, {
      [PROVIDER_ID]: {
        'sub-alpha': {
          type: 'oauth2',
          token: { access_token: 'access-sub-alpha', refresh_token: 'refresh-sub-alpha', token_type: 'Bearer', expires_in: 3600, scope: 'openid email' },
          identity: { id: 'sub-alpha', name: 'Alpha Channel' },
          updated: stamp(wired.ctx.meta.startTime.timestampUNIX),
        },
      },
    }, 'the document is created holding the account under its id');
    assert.strictEqual(metadata.tag, 'user/connections', 'and the metadata stamp');
    assert.ok(metadata.updated.timestampUNIX >= Math.floor(Date.parse(wired.ctx.meta.startTime.timestamp) / 1000), `stamped as it was written: ${JSON.stringify(metadata)}`);
  });

  test('refresh-with-only-provider-serves-the-one-account-a-user-holds', async () => {
    const wired = await lane({ accounts: [ALPHA()] });

    await refreshRoute({ ctx: wired.ctx, user: await owner(wired), data: { provider: PROVIDER_ID } });

    assertServed(wired.answered(), 'a refresh naming no id');
    assert.deepStrictEqual(stepsRun(), ['refresh:refresh-old-sub-alpha'], 'the one account refreshed');

    const accounts = await storedAccounts(wired);

    assert.deepStrictEqual(Object.keys(accounts), ['sub-alpha'], 'no lease or token was written beside the account');
    assert.strictEqual(accounts['sub-alpha'].token.access_token, 'refreshed-refresh-old-sub-alpha', 'the new token is stored on it');
    assert.strictEqual(accounts['sub-alpha'].refreshing, undefined, 'and its lease is released');
  });

  test('refresh-with-only-provider-is-refused-naming-id-when-two-accounts-exist', async () => {
    const wired = await lane({ max: 2, accounts: [ALPHA(), BETA()] });
    const before = await storedAccounts(wired);

    await refreshRoute({ ctx: wired.ctx, user: await owner(wired), data: { provider: PROVIDER_ID } });

    const response = wired.answered();

    assert.strictEqual(response.options.code, 400, `the refusal is a 400: ${messageOf(response)}`);
    assert.strictEqual(response.message, 'Several google connections exist: pass id.', 'it names the missing argument');
    assert.deepStrictEqual(stepsRun(), [], 'no refresh reached the provider');
    assert.deepStrictEqual(await storedAccounts(wired), before, 'and nothing was written');
  });

  test('refresh-with-id-refreshes-only-that-account', async () => {
    const wired = await lane({ max: 2, accounts: [ALPHA(), BETA()] });

    await refreshRoute({ ctx: wired.ctx, user: await owner(wired), data: { provider: PROVIDER_ID, id: 'sub-beta' } });

    assertServed(wired.answered(), 'a refresh naming its id');
    assert.deepStrictEqual(stepsRun(), ['refresh:refresh-old-sub-beta'], 'the named account, and only it, refreshed');

    const accounts = await storedAccounts(wired);

    assert.deepStrictEqual(Object.keys(accounts).sort(), ['sub-alpha', 'sub-beta'], 'no lease or token was written beside the accounts');
    assert.strictEqual(accounts['sub-beta'].token.access_token, 'refreshed-refresh-old-sub-beta', 'its new token is stored');
    assert.strictEqual(accounts['sub-beta'].refreshing, undefined, 'and its lease is released');
    assert.deepStrictEqual(accounts['sub-alpha'], ALPHA(), 'the other account is untouched');
  });

  test('disconnect-with-id-removes-only-that-record', async () => {
    const wired = await lane({ max: 2, accounts: [ALPHA(), BETA()] });

    await deleteRoute({ ctx: wired.ctx, user: await owner(wired), data: { provider: PROVIDER_ID, id: 'sub-alpha' } });

    const response = wired.answered();

    assertServed(response, 'a disconnect naming its id');
    assert.strictEqual(response.message.success, true, 'the disconnect succeeds');
    assert.deepStrictEqual(stepsRun(), ['revoke:access-old-sub-alpha'], "only the named account's token was revoked");
    assert.deepStrictEqual(await storedAccounts(wired), { 'sub-beta': BETA() }, "the other account and its token stay");
  });

  test('status-with-only-provider-lists-every-account-with-its-display-name', async () => {
    const wired = await lane({ max: 2, accounts: [ALPHA(), BETA()] });

    await getRoute({ ctx: wired.ctx, user: await owner(wired), data: { provider: PROVIDER_ID } });

    const response = wired.answered();

    assertServed(response, 'a status naming no id');
    assert.deepStrictEqual({ ...response.message, connections: [...(response.message.connections || [])].sort((a, b) => a.id.localeCompare(b.id)) }, {
      connections: [
        { id: 'sub-alpha', identity: { id: 'sub-alpha', name: 'Alpha Channel' }, status: 'connected' },
        { id: 'sub-beta', identity: { id: 'sub-beta', name: 'Beta Channel' }, status: 'connected' },
      ],
    }, `every account is listed, each with its identity and its own status: ${messageOf(response)}`);
  });

  test('a-document-still-in-the-old-one-level-shape-holds-no-accounts', async () => {
    // Until the users migration runs, the record sits at `connections.google`
    // itself: its keys (`type`, `token`, `identity`, `updated`) are not accounts
    const wired = await lane({ docs: { [`users/${USER_UID}`]: { auth: { uid: USER_UID }, metadata: { created: CREATED }, connections: { [PROVIDER_ID]: ALPHA() } } } });

    await getRoute({ ctx: wired.ctx, user: await owner(wired), data: { provider: PROVIDER_ID } });

    const status = wired.answered();

    assertServed(status, 'a status on an old-shape document');
    assert.deepStrictEqual(status.message, { status: 'disconnected' }, `no account is listed: ${messageOf(status)}`);

    assertServed(await tokenize(wired, 'sub-beta'), 'a tokenize at the default max of 1');
    assert.strictEqual((await storedAccounts(wired))['sub-beta'].token.access_token, 'access-sub-beta', 'the new account is stored under its id');
  });

  test('an-entry-holding-only-a-lease-is-not-an-account', async () => {
    const ghost = { refreshing: { instance: 'gone-instance', timestampUNIX: 1 } };
    const wired = await lane({ docs: { [`users/${USER_UID}`]: { auth: { uid: USER_UID }, metadata: { created: CREATED }, connections: { [PROVIDER_ID]: { 'sub-ghost': ghost } } } } });

    assertServed(await tokenize(wired, 'sub-alpha'), 'a tokenize at the default max of 1 beside a ghost');

    await getRoute({ ctx: wired.ctx, user: await owner(wired), data: { provider: PROVIDER_ID } });

    const status = wired.answered();

    assertServed(status, 'a status naming no id');
    assert.deepStrictEqual(status.message, { status: 'connected' }, `the one real account answers alone, the ghost unlisted: ${messageOf(status)}`);
  });

  test('an-identity-another-user-holds-is-refused-as-before', async () => {
    const theirs = { auth: { uid: OTHER_UID }, connections: { [PROVIDER_ID]: { 'sub-alpha': ALPHA() } } };
    const wired = await lane({ max: 2, docs: { [`users/${OTHER_UID}`]: theirs } });

    const response = await tokenize(wired, 'sub-alpha');

    assert.strictEqual(response.options.code, 400, `the refusal is a 400: ${messageOf(response)}`);
    assert.strictEqual(response.message, 'This Google account is already connected to a Test Brand account', 'the uniqueness message is unchanged');
    assert.deepStrictEqual(await storedAccounts(wired), {}, 'nothing was linked to the connecting user');
    assert.deepStrictEqual(await wired.read(`users/${OTHER_UID}`), theirs, 'and the holder keeps the account');
  });
});
