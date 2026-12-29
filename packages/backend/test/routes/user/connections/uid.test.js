/**
 * Test: routes/user/connections: which of its routes honor an admin's `uid`.
 * Starting a connect and making one serve the CONNECTING user's own browser, so a
 * `uid` there is a stale caller and the route answers 400 NAMING the argument.
 * The read, the refresh and the delete keep it: each acts AT THE PROVIDER on a
 * user's behalf, which a trusted server does with no browser in the loop.
 * The doc case pins that the connections guide names the admin firestore route
 * as the way a trusted service reads a stored token.
 * The routes are called directly in a lane of the case's own
 * (_connections-lane.js), whose provider's grant steps are overrides.
 */
const jetpack = require('fs-jetpack');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const getRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/get.js'));
const authorizeRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/authorize/get.js'));
const postRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/post.js'));
const refreshRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/refresh/post.js'));
const deleteRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/delete.js'));
const { encryptState } = require('../../../../dist/omega/routes/user/connections/_state.js');
const { validate } = require('../../../../dist/omega/helpers/schema.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { frameworkDoc } = require('../../../lib/_framework-doc.js');
const { connectionsLane } = require('../../../lib/_connections-lane.js');

const PROVIDER_ID = 'uid-fixture-782';
const PROVIDER_ENV_KEY = 'UID_FIXTURE_782';
const CALLER_UID = 'caller-782';
const OTHER_UID = 'other-782';
const DOC_PATH = frameworkDoc('backend', 'connections.md');

// The refusal of a `uid`, which names the routes that do take one
const REFUSAL = 'The uid parameter is not accepted here: this route acts on the authenticated user. An admin acts on somebody else with GET or DELETE /user/connections and with POST /user/connections/refresh.';

// The credentials the lane resolves for the fixture provider.
applyEnv({
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_ID`]: 'client-id-782',
  [`CONNECTIONS_${PROVIDER_ENV_KEY}_CLIENT_SECRET`]: 'client-secret-782',
});

// A provider that overrides every network step, so the whole lane runs with no
// authorization server behind it.
const PROVIDER_SOURCE = [
  'export default {',
  `  provider: '${PROVIDER_ID}',`,
  "  name: 'Uid Fixture',",
  "  urls: { authorize: 'https://provider.test/a', token: 'https://provider.test/t' },",
  "  async exchange() { return { access_token: 'access-782', refresh_token: 'refresh-782', token_type: 'Bearer', expires_in: 3600, scope: 'identify' }; },",
  "  async refresh() { return { access_token: 'refreshed-782', refresh_token: 'refresh-782', token_type: 'Bearer', expires_in: 3600, scope: 'identify' }; },",
  "  async identity() { return { id: 'fixture-user' }; },",
  '};',
].join('\n');

// The one linked account, keyed by the identity the fixture provider answers
const IDENTITY_ID = 'fixture-user';

/** The stored connection record a refresh or a delete acts on. */
function storedUser(uid) {
  return {
    id: uid,
    connections: {
      [PROVIDER_ID]: {
        [IDENTITY_ID]: {
          type: 'oauth2',
          token: { access_token: 'access-old', refresh_token: 'refresh-782' },
          identity: { id: IDENTITY_ID },
        },
      },
    },
  };
}

/** The lane, wired to the fixture provider, over the documents a case names. */
function lane(docs) {
  return connectionsLane({ people: [CALLER_UID], providers: { [PROVIDER_ID]: PROVIDER_SOURCE }, docs });
}

/** The linked account a user's document holds in Firestore, if any. */
async function storedRecord(wired, uid) {
  return (await wired.read(`users/${uid}`))?.connections?.[PROVIDER_ID]?.[IDENTITY_ID];
}

/**
 * The caller, as authenticate() resolved them — the resolved user IS the record
 * the lane reads on the self path (it only goes to Firestore for another uid),
 * so a self case that needs a stored connection carries it here.
 */
function userFor(uid, isAdmin, connected) {
  return {
    authenticated: true,
    auth: { uid },
    roles: { admin: !!isAdmin },
    ...(connected ? { connections: storedUser(uid).connections } : {}),
  };
}

describe('Connections: which routes honor an admin uid, and which refuse it', () => {
  test('authorize-with-a-passed-uid-answers-400-naming-it', async () => {
    const { ctx, changed, answered } = await lane();

    await authorizeRoute({
      ctx,
      user: userFor(CALLER_UID, true),
      data: { provider: PROVIDER_ID, redirect: false, uid: OTHER_UID },
    });

    const response = answered();

    assert.deepStrictEqual([response.options.code, response.message], [400, REFUSAL], 'even an ADMIN gets the 400');
    assert.deepStrictEqual(await changed(), [], 'nothing was written: no session was minted for anybody');
  });

  test('status-with-a-uid-as-an-admin-reads-that-users-record', async () => {
    const { ctx, answered } = await lane({ [`users/${OTHER_UID}`]: storedUser(OTHER_UID) });

    // The admin has no connection of their OWN: a status that answered for
    // the caller would say disconnected, so 'connected' can only have come
    // from the passed user's document.
    await getRoute({
      ctx,
      user: userFor(CALLER_UID, true),
      data: { provider: PROVIDER_ID, uid: OTHER_UID },
    });

    const response = answered();

    assert.strictEqual(response.options.code, undefined, `status checks a connection AT THE PROVIDER, so a trusted server may run it: ${response.message}`);
    assert.strictEqual(response.message.status, 'connected', "and the record it read is the PASSED user's");
  });

  test('tokenize-with-a-passed-uid-answers-400-naming-it', async () => {
    const { ctx, changed, answered } = await lane();

    await postRoute({
      ctx,
      user: userFor(CALLER_UID, true),
      data: {
        code: 'auth-code-782',
        encryptedState: encryptState({ provider: PROVIDER_ID, uid: CALLER_UID, csrf: 'csrf-782', ts: Date.now() }),
        uid: OTHER_UID,
      },
    });

    const response = answered();

    assert.deepStrictEqual([response.options.code, response.message], [400, REFUSAL], 'the code belongs to the browser that carried it');
    assert.deepStrictEqual(await changed(), [], 'the exchange never ran, so no record was written for either user');
  });

  test('refresh-with-a-uid-as-an-admin-acts-on-that-user', async () => {
    const wired = await lane({ [`users/${OTHER_UID}`]: storedUser(OTHER_UID) });

    await refreshRoute({
      ctx: wired.ctx,
      user: userFor(CALLER_UID, true),
      data: { provider: PROVIDER_ID, uid: OTHER_UID },
    });

    const response = wired.answered();

    assert.strictEqual(response.options.code, undefined, `a trusted server may refresh on a user's behalf: ${response.message}`);
    assert.strictEqual(response.message.success, true, 'and the refresh reports success');
    assert.strictEqual(response.message.token.access_token, 'refreshed-782', 'carrying the token it stored');

    assert.strictEqual((await storedRecord(wired, OTHER_UID)).token.access_token, 'refreshed-782', "the new token landed on the PASSED user's document");
    assert.deepStrictEqual(await wired.changed(), [`users/${OTHER_UID}`], "and nothing landed on the admin's own, not even the lease");
  });

  test('delete-with-a-uid-as-an-admin-acts-on-that-user', async () => {
    const wired = await lane({ [`users/${OTHER_UID}`]: storedUser(OTHER_UID) });

    await deleteRoute({
      ctx: wired.ctx,
      user: userFor(CALLER_UID, true),
      data: { provider: PROVIDER_ID, uid: OTHER_UID },
    });

    const response = wired.answered();

    assert.strictEqual(response.options.code, undefined, `a trusted server may revoke on a user's behalf: ${response.message}`);

    const { id, connections } = await wired.read(`users/${OTHER_UID}`);

    assert.deepStrictEqual({ id, connections }, { id: OTHER_UID, connections: { [PROVIDER_ID]: {} } }, "the deletion hit the PASSED user's document, and it is the one account's record that went");
    assert.deepStrictEqual(await wired.changed(), [`users/${OTHER_UID}`], "and nothing touched the admin's own");
  });

  test('status-refresh-and-delete-with-a-uid-as-a-non-admin-answer-403', async () => {
    const docs = { [`users/${OTHER_UID}`]: storedUser(OTHER_UID) };

    const statusLane = await lane(docs);

    await getRoute({
      ctx: statusLane.ctx,
      user: userFor(CALLER_UID, false),
      data: { provider: PROVIDER_ID, uid: OTHER_UID },
    });

    assert.strictEqual(statusLane.answered().options.code, 403, "only an admin reads somebody else's connection status");
    assert.deepStrictEqual(await statusLane.changed(), [], 'and nothing was removed from their record');

    const refreshLane = await lane(docs);

    await refreshRoute({
      ctx: refreshLane.ctx,
      user: userFor(CALLER_UID, false),
      data: { provider: PROVIDER_ID, uid: OTHER_UID },
    });

    assert.strictEqual(refreshLane.answered().options.code, 403, 'only an admin refreshes for somebody else');
    assert.deepStrictEqual(await refreshLane.changed(), [], 'and nothing was written');

    const deleteLane = await lane(docs);

    await deleteRoute({
      ctx: deleteLane.ctx,
      user: userFor(CALLER_UID, false),
      data: { provider: PROVIDER_ID, uid: OTHER_UID },
    });

    assert.strictEqual(deleteLane.answered().options.code, 403, 'only an admin revokes for somebody else');
    assert.deepStrictEqual(await deleteLane.changed(), [], 'and nothing was deleted');
  });

  test('the-self-path-of-authorize-and-status-is-unchanged', async () => {
    const authorizeLane = await lane();

    await authorizeRoute({
      ctx: authorizeLane.ctx,
      user: userFor(CALLER_UID, false),
      data: { provider: PROVIDER_ID, redirect: false },
    });

    const authorized = authorizeLane.answered();

    assert.strictEqual(authorized.options.code, undefined, `no uid, no 400: ${authorized.message}`);
    assert.match(authorized.message.url, /^https:\/\/provider\.test\/a\?/, "the provider's authorize url comes back");

    const session = await authorizeLane.read(`usage/${CALLER_UID}`);

    assert.ok(session, "the one-time session was minted on the CALLER's usage document");
    assert.ok(session.connections[PROVIDER_ID].csrf, 'with its CSRF token');

    const statusLane = await lane();

    await getRoute({
      ctx: statusLane.ctx,
      user: userFor(CALLER_UID, false, true),
      data: { provider: PROVIDER_ID },
    });

    const status = statusLane.answered();

    assert.strictEqual(status.options.code, undefined, `status still answers the caller: ${status.message}`);
    assert.strictEqual(status.message.status, 'connected', 'and the stored record reads connected');
  });

  test('the-self-path-of-tokenize-refresh-and-delete-is-unchanged', async () => {
    const tokenizeLane = await lane({
      [`usage/${CALLER_UID}`]: { connections: { [PROVIDER_ID]: { csrf: 'csrf-782', verifier: null, createdAt: Date.now() } } },
    });

    await postRoute({
      ctx: tokenizeLane.ctx,
      user: userFor(CALLER_UID, false),
      data: {
        code: 'auth-code-782',
        encryptedState: encryptState({ provider: PROVIDER_ID, uid: CALLER_UID, csrf: 'csrf-782', ts: Date.now() }),
      },
    });

    const tokenized = tokenizeLane.answered();

    assert.strictEqual(tokenized.options.code, undefined, `the callback page's call still completes: ${tokenized.message}`);
    assert.strictEqual(tokenized.message.success, true, 'reporting success');

    const record = await storedRecord(tokenizeLane, CALLER_UID);

    assert.ok(record, "and the record landed on the state's user, under the identity id");
    assert.strictEqual(record.token.access_token, 'access-782', 'carrying the exchanged token');

    // The refresh reads the record in its lease TRANSACTION, so the caller's
    // own document is what it spends, seeded here like any other
    const refreshLane = await lane({ [`users/${CALLER_UID}`]: storedUser(CALLER_UID) });

    await refreshRoute({
      ctx: refreshLane.ctx,
      user: userFor(CALLER_UID, false, true),
      data: { provider: PROVIDER_ID },
    });

    assert.strictEqual(refreshLane.answered().options.code, undefined, 'a user still refreshes their own token');
    assert.strictEqual(refreshLane.answered().message.token.access_token, 'refreshed-782', 'and gets it back in the answer');
    assert.strictEqual((await storedRecord(refreshLane, CALLER_UID)).token.access_token, 'refreshed-782', 'on their own document');

    const deleteLane = await lane({ [`users/${CALLER_UID}`]: storedUser(CALLER_UID) });

    await deleteRoute({
      ctx: deleteLane.ctx,
      user: userFor(CALLER_UID, false, true),
      data: { provider: PROVIDER_ID },
    });

    assert.strictEqual(deleteLane.answered().options.code, undefined, 'and still disconnects their own');
    assert.strictEqual(await storedRecord(deleteLane, CALLER_UID), undefined, 'on their own document');
  });

  // `uid` must carry NO default: one (the caller's own uid) would set
  // `settings.uid` on every request, and droppedUidError() fires on any value,
  // so every self `authorize` and every callback-page `tokenize` would answer
  // 400. Restoring a default is the regression this case catches.
  test('the-schemas-declare-uid-with-no-default', async () => {
    // Resolved the way services/settings.js does: the module is a function
    // of the request's raw parts answering a declaration, validated by
    // helpers/schema.js. Every call names a provider, which some of them require.
    const context = { user: null, body: {}, query: {}, path: '', method: 'POST', headers: {}, geolocation: {} };

    for (const file of ['get.js', 'authorize/get.js', 'post.js', 'refresh/post.js']) {
      const declaration = loadHandler(require.resolve(`../../../../dist/omega/schemas/user/connections/${file}`))(context);
      const uidOf = (input) => validate(declaration, { provider: 'google', ...input }).data.uid;

      // An absent optional string resolves to the empty value, which is what
      // droppedUidError() reads as "no uid was passed"
      assert.strictEqual(uidOf({}), '', `${file} resolves uid to the empty value, never a uid of its own`);
      // The field stays DECLARED, or a stale caller's value would be stripped
      // as an unknown key and never reach the 400 that names it
      assert.strictEqual(uidOf({ uid: OTHER_UID }), OTHER_UID, `${file} hands a passed uid to its route`);
    }
  });

  // `GET /user` has no `uid` parameter, so the doc never sends a trusted service
  // to one.
  test('the-doc-sends-a-trusted-read-to-the-admin-firestore-route', async () => {
    const doc = jetpack.read(DOC_PATH);

    assert.ok(doc, `the doc is where the test expects it: ${DOC_PATH}`);
    assert.match(doc, /admin\/firestore/, 'the trusted read is the admin firestore route');
    assert.match(doc, /plain text/, 'and the doc says plainly how the token is stored');

    const readSection = doc.slice(doc.indexOf('## Reading the token from another target'));

    assert.ok(readSection.startsWith('## Reading the token from another target'), 'the section is still there to be read');
    assert.match(readSection, /admin\/firestore\?path=users\//, 'and it is the admin firestore read a trusted service is sent to');

    // Every line of the section that names `GET /omega/user` (the route
    // itself, not `/omega/user/connections`) either says nothing about a
    // uid or says it takes none, never that it accepts one.
    const userLines = readSection.split('\n').filter((line) => /\/omega\/user\b(?!\/)/.test(line));

    assert.strictEqual(userLines.length > 0, true, 'the read as the user is still documented');

    for (const line of userLines) {
      const claimsUid = /uid/.test(line) && !/\bno `?uid`?/i.test(line);

      assert.strictEqual(claimsUid, false, `GET /user is never described as taking a uid: ${line}`);
    }

    // The claim ruled out: an admin sent back to "the same call" with `uid`,
    // where "the same call" is the GET /user above it.
    assert.strictEqual(/same call[^\n]*uid/i.test(readSection), false, 'no bullet sends an admin back to that call with a uid');
  });
});
