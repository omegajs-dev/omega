/**
 * Test: routes/user/connections/authorize: its optional `returnUrl` path, so a
 * brand page that starts a connect gets the user back to itself. It rides the
 * SAME encrypted state the CSRF token does and comes back as the connect is made.
 *
 * It takes a PATH, and the 400 is what makes it one: an absolute URL, a
 * protocol-relative `//host`, a backslash, whitespace or a `javascript:` scheme
 * is an off-site destination for a value the browser is about to be sent to.
 * The routes are called directly in a lane of the case's own (_connections-lane.js),
 * so a tokenize leg spends the very session its authorize leg stored.
 */
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const getRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/get.js'));
const authorizeRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/authorize/get.js'));
const postRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/post.js'));
const { decryptState } = require('../../../../dist/omega/routes/user/connections/_state.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { connectionsLane } = require('../../../lib/_connections-lane.js');

const PROVIDER_ID = 'return-fixture-784';
const PROVIDER_ENV_KEY = 'RETURN_FIXTURE_784';
const CALLER_UID = 'caller-784';
const RETURN_URL = '/dashboard/channels?tab=live#connections';

// The credentials the lane resolves for the fixture provider.
applyEnv({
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

/** The caller, as authenticate() resolved them. */
function userFor(uid) {
  return { authenticated: true, auth: { uid }, roles: { admin: false } };
}

/**
 * One authorize leg: its lane, the encrypted state it minted, and every document
 * it stored, the one-time session tokenize spends among them.
 */
async function authorize(settings) {
  const lane = await connectionsLane({ people: [CALLER_UID], providers: { [PROVIDER_ID]: PROVIDER_SOURCE } });

  await authorizeRoute({
    ctx: lane.ctx,
    user: userFor(CALLER_UID),
    data: { provider: PROVIDER_ID, redirect: false, ...settings },
  });

  const response = lane.answered();
  const url = response.message && response.message.url;

  return {
    lane,
    response,
    stored: [...await lane.all()],
    encryptedState: url ? new URL(url).searchParams.get('state') : null,
  };
}

/** The tokenize leg that spends an authorize leg's state and session. */
async function tokenize({ lane, encryptedState }) {
  await postRoute({
    ctx: lane.ctx,
    user: userFor(CALLER_UID),
    data: { code: 'auth-code-784', encryptedState },
  });

  return lane.answered();
}

describe('Connections: the optional returnUrl path on authorize', () => {
  test('a-valid-returnurl-rides-the-state-and-comes-back-at-tokenize', async () => {
    const leg = await authorize({ returnUrl: RETURN_URL });

    assert.strictEqual(leg.response.options.code, undefined, `a path on the site is accepted: ${leg.response.message}`);
    assert.ok(leg.encryptedState, 'the authorize url carries the encrypted state');

    // The path is CARRIED, not answered: the browser leaves for the provider
    // in between, and the state is the only thing that survives the trip
    const state = decryptState(leg.encryptedState);

    assert.strictEqual(state.returnUrl, RETURN_URL, 'the state carries the path, query and hash included');
    assert.deepStrictEqual(leg.stored.map(([docPath]) => docPath), [`usage/${CALLER_UID}`], 'the one-time session is all that is stored');
    assert.strictEqual(JSON.stringify(leg.stored).includes(RETURN_URL), false, 'and it holds nothing of the path');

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
    assert.deepStrictEqual(leg.stored, [], 'and nothing was minted: no session, no state');
  });

  test('status-refuses-a-returnurl-it-would-otherwise-ignore', async () => {
    const lane = await connectionsLane({ providers: { [PROVIDER_ID]: PROVIDER_SOURCE } });

    await getRoute({ ctx: lane.ctx, user: userFor(CALLER_UID), data: { provider: PROVIDER_ID, returnUrl: RETURN_URL } });

    const { message, options } = lane.answered();

    assert.deepStrictEqual([options.code, message], [400, 'The returnUrl parameter is only accepted by GET /user/connections/authorize.']);
    assert.deepStrictEqual([...await lane.all()], [], 'and nothing was written');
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
