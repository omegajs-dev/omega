/**
 * Test: routes/user/connections: the ROUTE owns identity uniqueness. The
 * "already connected" check lives in `tokenize`, runs ONE query, and refuses
 * only a document that is not the connecting user's own, so a reconnect passes.
 *
 * Also pinned: an `identity()` with no string `id` is a PROGRAMMER error (it
 * throws naming the file), Google matches on `sub` rather than an email, and
 * every packaged provider satisfies the shape the lane asserts at load.
 *
 * Offline: the routes are called directly with a hand-rolled ctx and a recording
 * Firestore stand-in, and the fixture provider overrides every external step.
 */
const path = require('path');
const jetpack = require('fs-jetpack');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const postRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/post.js'));
const { encryptState } = require('../../../../dist/omega/routes/user/connections/_state.js');
const { assertProviderShape } = require('../../../../dist/omega/routes/user/connections/_providers.js');
const google = require('../../../../dist/omega/routes/user/connections/providers/google.js');
const discord = require('../../../../dist/omega/routes/user/connections/providers/discord.js');
const spotify = require('../../../../dist/omega/routes/user/connections/providers/spotify.js');
const twitch = require('../../../../dist/omega/routes/user/connections/providers/twitch.js');
const kick = require('../../../../dist/omega/routes/user/connections/providers/kick.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');
const { recordingFirestore } = require('../../../lib/_recording-firestore.js');

const PROVIDER_ID = 'identity-fixture-793';
const OWNER_UID = 'owner-793';
const OTHER_UID = 'stranger-793';
const IDENTITY_ID = 'provider-account-793';

/** The fixture provider: every network step is an override, `identity` included. */
function providerSource({ identity = `{ id: '${IDENTITY_ID}', name: 'Fixture User' }` } = {}) {
  return [
    'export default {',
    `  provider: '${PROVIDER_ID}',`,
    "  name: 'Identity Fixture',",
    "  urls: { authorize: 'https://provider.test/a', token: 'https://provider.test/t' },",
    "  async exchange() { return { access_token: 'access-793', refresh_token: 'refresh-793', token_type: 'Bearer', expires_in: 3600, scope: 'identify' }; },",
    `  async identity() { return ${identity}; },`,
    '};',
  ].join('\n');
}

/** The lane, wired: a brand provider dir, a recording Firestore, and a ctx. */
function lane({ source = providerSource(), matches = [] } = {}) {
  const cwd = mkTmp('omega-connections-793-');

  jetpack.write(path.join(cwd, 'connections', `${PROVIDER_ID}.js`), source);

  const { admin, writes, queries } = recordingFirestore({
    docs: { [`usage/${OWNER_UID}`]: { connections: { [PROVIDER_ID]: { csrf: 'csrf-793', verifier: null, createdAt: Date.now() } } } },
    matches,
  });

  const omega = {
    cwd,
    firebase: { admin },
    project: { websiteUrl: 'https://brand.test' },
    config: { brand: { name: 'Test Brand' } },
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
    meta: { startTime: { timestamp: 'now', timestampUNIX: 1 } },
  };

  return { ctx, writes, queries, responses };
}

/** One tokenize leg against the fixture provider. */
async function tokenize(options) {
  const wired = lane(options);

  const encryptedState = encryptState({ provider: PROVIDER_ID, uid: OWNER_UID, csrf: 'csrf-793', ts: Date.now() });

  const thrown = await postRoute({
    ctx: wired.ctx,
    user: {},
    data: { action: 'tokenize', code: 'auth-code-793', encryptedState },
  }).catch((e) => e);

  return { ...wired, thrown, answer: wired.responses[wired.responses.length - 1] || {} };
}

/** A matched user document, as a query snapshot carries it. */
function matchedDoc(uid) {
  return { id: uid, data: () => ({ connections: { [PROVIDER_ID]: { [IDENTITY_ID]: { identity: { id: IDENTITY_ID } } } } }) };
}

/** A JWT with the given payload: Google's id_token, as jwt-decode reads it. */
function idToken(payload) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

  return `${part({ alg: 'RS256' })}.${part(payload)}.signature`;
}

describe('Connections: the route owns identity uniqueness', () => {
  // The ordinary "connect again" matches the caller's OWN document, which
  // must never read as somebody else's
  test('reconnecting-your-own-account-passes', async () => {
    const run = await tokenize({ matches: [matchedDoc(OWNER_UID)] });

    assert.strictEqual(run.answer.options.code, undefined, `a user reconnecting is not a conflict: ${run.answer.message}`);
    assert.strictEqual(run.answer.message.success, true, 'the exchange completes');

    const stored = run.writes.find((write) => write.path === `users/${OWNER_UID}` && write.payload.connections);

    assert.ok(stored, 'and the record is written');
    assert.strictEqual(stored.payload.connections[PROVIDER_ID][IDENTITY_ID].identity.id, IDENTITY_ID, 'under the identity the provider answered');
  });

  test('the-query-is-one-lookup-on-the-identity-id', async () => {
    const run = await tokenize({ matches: [] });

    assert.strictEqual(run.queries.length, 1, `ONE query, whatever the answer: ${JSON.stringify(run.queries)}`);
    // The id is a map key, so the field is a FieldPath (an id may carry a `.`)
    const { field, ...rest } = run.queries[0];

    assert.deepStrictEqual(rest, { collection: 'users', operator: '==', value: IDENTITY_ID }, 'an equality on the identity id');
    assert.deepStrictEqual(typeof field === 'string' ? field.split('.') : field.segments, ['connections', PROVIDER_ID, IDENTITY_ID, 'identity', 'id'], 'on the stored identity id, at its own record under the provider');
  });

  test('another-users-account-is-refused-with-400', async () => {
    const run = await tokenize({ matches: [matchedDoc(OTHER_UID)] });

    assert.strictEqual(run.answer.options.code, 400, `a connection somebody else holds is refused: ${run.answer.message}`);
    assert.match(run.answer.message, /Identity Fixture/, "naming the provider by its human name");
    assert.match(run.answer.message, /Test Brand/, 'and the brand it is already connected to');
    assert.strictEqual(run.writes.some((write) => write.path.startsWith('users/')), false, 'and nothing is written to any user');
  });

  // Not a 400: a caller cannot fix this, and a connection the lane cannot
  // match would silently let two accounts hold one identity
  test('an-identity-with-no-string-id-throws-naming-the-provider-file', async () => {
    const run = await tokenize({ source: providerSource({ identity: "{ name: 'No Id' }" }) });

    assert.ok(run.thrown instanceof Error, 'a provider that answers no id is a programmer error, not a refusal');
    assert.match(run.thrown.message, new RegExp(`${PROVIDER_ID}\\.js`), `the message names the file: ${run.thrown.message}`);
    assert.match(run.thrown.message, /id/, 'and the field it is missing');
    assert.strictEqual(run.writes.some((write) => write.path.startsWith('users/')), false, 'nothing was stored');

    const numeric = await tokenize({ source: providerSource({ identity: '{ id: 12345 }' }) });

    assert.ok(numeric.thrown instanceof Error, 'a number is not an id either: the query would never match one');
  });

  // An email changes hands, a `sub` does not
  test('google-answers-its-id-from-sub', async () => {
    const identity = await google.identity({
      ctx: { log() {} },
      uid: OWNER_UID,
      token: { access_token: 'access-793', id_token: idToken({ sub: '110000000000000000001', email: 'buyer@example.com', name: 'Ian' }) },
    });

    assert.strictEqual(identity.id, '110000000000000000001', 'the id the route matches on is the sub');
    assert.strictEqual(identity.sub, '110000000000000000001', 'and the decoded profile is stored whole');
    assert.strictEqual(identity.email, 'buyer@example.com', 'email included: it is just no longer the key');
  });

  test('every-packaged-provider-satisfies-the-shape', async () => {
    for (const provider of [google, discord, spotify, twitch, kick]) {
      const file = `${provider.provider}.js`;

      assert.strictEqual(assertProviderShape(provider, file), provider, `${file} loads`);
      assert.strictEqual(typeof provider.identity, 'function', `${file} declares identity()`);
      assert.ok(provider.urls.authorize, `${file} says where the user is sent`);
      assert.ok(provider.urls.token, `${file} says how the code becomes a token`);
      assert.strictEqual(provider.urls.status, undefined, `${file} declares no dead urls.status`);
      assert.strictEqual(provider.urls.tokenize, undefined, `${file} has no urls.tokenize any more`);
      assert.strictEqual(provider.urls.refresh, undefined, `${file} has no urls.refresh any more`);
      assert.strictEqual(provider.authParams, undefined, `${file} names its extra params \`params\``);
      assert.strictEqual(provider.verifyIdentity, undefined, `${file} carries no verifyIdentity()`);
      assert.strictEqual(provider.revokeToken, undefined, `${file} carries no revokeToken()`);
      assert.strictEqual(provider.verifyConnection, undefined, `${file} carries no verifyConnection()`);
    }

    assert.strictEqual(typeof google.revoke, 'function', 'Google keeps its own revoke (the endpoint takes the token alone)');
    assert.strictEqual(typeof kick.revoke, 'function', 'and Kick (it wants a token hint)');
    assert.strictEqual(discord.revoke, undefined, 'Discord uses the RFC 7009 default');
    assert.strictEqual(twitch.revoke, undefined, 'and Twitch');
    assert.strictEqual(spotify.urls.revoke, undefined, 'Spotify declares no revoke url at all');
  });
});
