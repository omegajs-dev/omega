/**
 * Test: routes/user/connections: brand providers, PKCE, and the overridable
 * steps. A BRAND file (`${omega.cwd}/connections/<name>.js`) wins over the
 * package's own; `pkce: 'S256'` is a DECLARATION (RFC 7636 challenge on the
 * authorize URL, verifier on the exchange); `authorize` / `exchange` / `refresh`
 * / `revoke` override the defaults as METHODS on the module; the default
 * `revoke` is the RFC 7009 POST, and no `urls.revoke` answers "unsupported".
 *
 * A step's one seam is `context.fetch`, which a case hands a recorder. The identity
 * checks stand `wonderful-fetch` in through the require cache: their APIs are real
 * external services. A route runs over the emulator (_connections-lane.js).
 */
const assert = require('node:assert/strict');
const { describe, test, after, applyEnv, stubModule } = require('@omega.js/backend/test');

applyEnv({
  // A stale value the Twitch identity call must never read: its credentials ride the context
  CONNECTIONS_TWITCH_CLIENT_ID: 'never-read-793',
  // Without its client id the service is refused before the exchange a case makes fail
  CONNECTIONS_FAILING_EXCHANGE_CLIENT_ID: 'client-id-793',
  CONNECTIONS_LINKING_CLIENT_ID: 'client-id-linking',
});

// Stand wonderful-fetch in BEFORE the lane is required: `_grant.js` and the
// packaged providers reach it at module load. Restored after the file.
const identityCalls = [];
let identityResponse = {};

const unstubFetch = stubModule(require.resolve('wonderful-fetch'), async (url, options) => {
  identityCalls.push({ url, options });
  return identityResponse;
});

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const postRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/post.js'));
const deleteRoute = loadHandler(require.resolve('../../../../dist/omega/routes/user/connections/delete.js'));
const twitch = require('../../../../dist/omega/routes/user/connections/providers/twitch.js');
const kick = require('../../../../dist/omega/routes/user/connections/providers/kick.js');
const spotify = require('../../../../dist/omega/routes/user/connections/providers/spotify.js');

const {
  generatePkcePair,
  pkceChallenge,
  encryptState,
} = require('../../../../dist/omega/routes/user/connections/_state.js');
const {
  defaultAuthorize,
  defaultExchange,
  defaultRefresh,
  defaultRevoke,
  runStep,
  REVOKE_UNSUPPORTED,
} = require('../../../../dist/omega/routes/user/connections/_grant.js');
const { loadProvider } = require('../../../../dist/omega/routes/user/connections/_providers.js');
const { dispatch } = require('../../../../dist/omega/router.js');
const { connectionsLane, brandOmega, laneRequest } = require('../../../lib/_connections-lane.js');
const { serveOnce } = require('../../../lib/_handler-cases.js');

// The brand with no provider file of its own, and a request on it: what a step called alone is handed
const BARE_BRAND = brandOmega({});
const { ctx: stepCtx } = laneRequest(BARE_BRAND);

// RFC 7636 appendix B — the one published verifier/challenge pair, so the S256
// math is checked against something other than itself.
const RFC_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const RFC_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

const PLAIN_PROVIDER = {
  provider: 'plain-fixture',
  name: 'Plain Fixture',
  urls: {
    authorize: 'https://provider.test/authorize',
    token: 'https://provider.test/token',
    revoke: 'https://provider.test/revoke',
  },
  scope: ['identify'],
  params: { prompt: 'consent' },
  async identity() {
    return { id: 'plain-fixture-user' };
  },
};

const PKCE_PROVIDER = {
  ...PLAIN_PROVIDER,
  provider: 'pkce-fixture',
  name: 'PKCE Fixture',
  pkce: 'S256',
};

/** The context the routes hand a step, with a recording fetch seam. */
function stepContext(provider, extra) {
  const calls = [];

  const context = {
    provider,
    providerName: provider.provider,
    omega: BARE_BRAND,
    ctx: stepCtx,
    uid: 'user-793',
    clientId: 'client-id-771',
    clientSecret: 'client-secret-771',
    redirectUri: 'https://brand.test/connections/callback',
    scope: provider.scope || [],
    state: 'encrypted-state-771',
    pkce: null,
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { access_token: 'access-771', refresh_token: 'refresh-771' };
    },
    ...extra,
  };

  return { context, calls };
}

/** The body a step posted, as a plain object. */
function postedBody(call) {
  return Object.fromEntries(new URLSearchParams(call.options.body));
}

describe('Connections grant: brand providers, PKCE, and the overridable steps', () => {
  after(unstubFetch);

  test('the-pkce-pair-is-the-rfc-7636-one', async () => {
    assert.strictEqual(pkceChallenge(RFC_VERIFIER), RFC_CHALLENGE, 'S256 of the published verifier is the published challenge');

    const pair = generatePkcePair();

    assert.strictEqual(pair.verifier.length, 43, `32 random bytes base64url is 43 chars: ${pair.verifier.length}`);
    assert.match(pair.verifier, /^[A-Za-z0-9_-]+$/, 'the verifier is base64url: no +, / or = to be re-encoded in a query');
    assert.match(pair.challenge, /^[A-Za-z0-9_-]+$/, 'and so is the challenge');
    assert.strictEqual(pair.challenge, pkceChallenge(pair.verifier), 'the pair is a real pair');
    assert.notStrictEqual(pair.verifier, generatePkcePair().verifier, 'every authorize mints its own');
  });

  test('the-authorize-url-carries-the-challenge-only-for-a-pkce-provider', async () => {
    const pkce = generatePkcePair();

    const withPkce = new URL(defaultAuthorize(stepContext(PKCE_PROVIDER, { pkce }).context));

    assert.strictEqual(withPkce.searchParams.get('code_challenge'), pkce.challenge, 'the challenge rides the URL');
    assert.strictEqual(withPkce.searchParams.get('code_challenge_method'), 'S256', 'and names its method');
    assert.strictEqual(withPkce.searchParams.get('code_verifier'), null, 'the VERIFIER never leaves the server on this leg');

    // The rest of the URL is what it always was
    assert.strictEqual(withPkce.searchParams.get('client_id'), 'client-id-771', 'the client id');
    assert.strictEqual(withPkce.searchParams.get('redirect_uri'), 'https://brand.test/connections/callback', 'the redirect uri');
    assert.strictEqual(withPkce.searchParams.get('response_type'), 'code', 'the response type');
    assert.strictEqual(withPkce.searchParams.get('state'), 'encrypted-state-771', 'the encrypted state');
    assert.strictEqual(withPkce.searchParams.get('scope'), 'identify', 'the resolved scope, space-joined');
    assert.strictEqual(withPkce.searchParams.get('prompt'), 'consent', "the provider's own `params`");

    const withoutPkce = new URL(defaultAuthorize(stepContext(PLAIN_PROVIDER).context));

    assert.strictEqual(withoutPkce.searchParams.get('code_challenge'), null, 'a provider that declares no PKCE sends none');
    assert.strictEqual(withoutPkce.searchParams.get('code_challenge_method'), null, 'and no method either');
  });

  test('the-exchange-body-carries-the-code-verifier-only-for-a-pkce-provider', async () => {
    const pkce = generatePkcePair();
    const withPkce = stepContext(PKCE_PROVIDER, { pkce, code: 'auth-code-771' });

    const response = await defaultExchange.call(PKCE_PROVIDER, withPkce.context);

    assert.strictEqual(response.access_token, 'access-771', "the step answers the token endpoint's response");
    assert.strictEqual(withPkce.calls.length, 1, 'one call to the token endpoint');
    assert.strictEqual(withPkce.calls[0].url, 'https://provider.test/token', "the provider's ONE token url");
    assert.strictEqual(withPkce.calls[0].options.timeout, 60000, 'the exchange keeps its 60s: it holds no lease');

    const body = postedBody(withPkce.calls[0]);

    assert.strictEqual(body.code_verifier, pkce.verifier, 'the verifier proves the challenge');
    assert.strictEqual(body.grant_type, 'authorization_code', 'the grant type');
    assert.strictEqual(body.code, 'auth-code-771', 'the code');
    assert.strictEqual(body.client_id, 'client-id-771', 'the client id');
    assert.strictEqual(body.client_secret, 'client-secret-771', 'the client secret');
    assert.strictEqual(body.redirect_uri, 'https://brand.test/connections/callback', 'the redirect uri');

    const withoutPkce = stepContext(PLAIN_PROVIDER, { code: 'auth-code-771' });

    await defaultExchange.call(PLAIN_PROVIDER, withoutPkce.context);

    assert.strictEqual(postedBody(withoutPkce.calls[0]).code_verifier, undefined, 'a provider that declares no PKCE sends none');
  });

  test('the-default-refresh-posts-the-stored-refresh-token-to-the-same-url', async () => {
    const { context, calls } = stepContext(PLAIN_PROVIDER, {
      token: { access_token: 'old-access', refresh_token: 'stored-refresh-771' },
    });

    await defaultRefresh.call(PLAIN_PROVIDER, context);

    const body = postedBody(calls[0]);

    assert.strictEqual(calls[0].url, 'https://provider.test/token', 'the exchange and the refresh are ONE endpoint');
    assert.strictEqual(calls[0].options.timeout, 20000, 'and 20s to answer in: a refresh runs while holding the 30s lease, so it may not outlive it');
    assert.strictEqual(body.grant_type, 'refresh_token', 'the grant type');
    assert.strictEqual(body.refresh_token, 'stored-refresh-771', 'the token the record holds');
    assert.strictEqual(body.code_verifier, undefined, 'a refresh has no verifier to send');
  });

  // Revoking is a step with a default, never a per-provider function with
  // its own signature, and the default is the RFC
  test('the-default-revoke-is-the-rfc-7009-post', async () => {
    const { context, calls } = stepContext(PLAIN_PROVIDER, {
      token: { access_token: 'access-793', refresh_token: 'refresh-793' },
    });

    const answer = await defaultRevoke.call(PLAIN_PROVIDER, context);

    assert.strictEqual(answer, undefined, 'a revoke that worked answers nothing');
    assert.strictEqual(calls[0].url, 'https://provider.test/revoke', "the provider's revoke url");
    assert.strictEqual(calls[0].options.method, 'POST', 'as a POST');

    const body = postedBody(calls[0]);

    assert.strictEqual(body.token, 'access-793', 'carrying the access token');
    assert.strictEqual(body.client_id, 'client-id-771', 'and the client the provider knows this app by');
    assert.strictEqual(body.client_secret, 'client-secret-771', 'with its secret when there is one');

    // A public client has none to send
    const publicClient = stepContext(PLAIN_PROVIDER, { clientSecret: '', token: { access_token: 'access-793' } });

    await defaultRevoke.call(PLAIN_PROVIDER, publicClient.context);

    assert.strictEqual('client_secret' in postedBody(publicClient.calls[0]), false, 'an empty secret is no secret here either');
  });

  test('a-provider-with-no-revoke-url-answers-unsupported-and-calls-nothing', async () => {
    const noRevoke = { ...PLAIN_PROVIDER, urls: { authorize: 'https://provider.test/authorize', token: 'https://provider.test/token' } };
    const { context, calls } = stepContext(noRevoke, { token: { access_token: 'access-793' } });

    const answer = await defaultRevoke.call(noRevoke, context);

    assert.strictEqual(answer, REVOKE_UNSUPPORTED, 'the step says so rather than pretending it revoked');
    assert.strictEqual(calls.length, 0, 'and no request went out');
    assert.strictEqual(spotify.urls.revoke, undefined, 'Spotify is the packaged provider in exactly this position');
  });

  // The record goes whatever the provider says: the user asked to be
  // disconnected, and a provider that cannot revoke does not get a veto
  test('the-delete-removes-the-record-even-when-the-revoke-cannot-run', async () => {
    const providers = {
      'unrevokable-793': [
        'export default {',
        "  provider: 'unrevokable-793',",
        "  name: 'Unrevokable',",
        "  urls: { authorize: 'https://brand.test/a', token: 'https://brand.test/t' },",
        "  async identity() { return { id: 'x' }; },",
        '};',
      ].join('\n'),
    };
    const account = (id) => ({ token: { access_token: 'access-793' }, identity: { id } });
    const { ctx, read, logs, answered } = await connectionsLane({
      providers,
      docs: { 'users/user-793': { connections: { 'unrevokable-793': { x: account('x') }, twitch: { y: account('y') } } } },
    });

    await deleteRoute({
      ctx,
      user: {
        authenticated: true,
        auth: { uid: 'user-793' },
        roles: { admin: false },
        connections: { 'unrevokable-793': { x: account('x') } },
      },
      data: { provider: 'unrevokable-793' },
    });

    assert.strictEqual(answered().message.success, true, 'the disconnect succeeds');
    assert.ok(logs.some((line) => line.includes('unsupported')), `and the log says the provider could not be told: ${logs.join(' | ')}`);
    assert.deepStrictEqual((await read('users/user-793')).connections, { 'unrevokable-793': {}, twitch: { y: account('y') } }, "the one account's record is the one that went");
  });

  // A PUBLIC client: Twitch registers one, the brand holds a client id and no
  // secret, and an empty `client_secret=` in the body reads to a token
  // endpoint as a WRONG secret, not as no secret, and it refuses the grant.
  test('a-public-client-sends-no-client_secret-key-at-all', async () => {
    const omega = brandOmega({
      'public-fixture-785': "export default { provider: 'public-fixture-785', name: 'Public Fixture', urls: { authorize: 'https://brand.test/a', token: 'https://brand.test/t' }, async identity() { return { id: 'x' }; } };",
    });

    // The credentials as the LANE resolves them for a provider whose
    // CONNECTIONS_<PROVIDER>_CLIENT_SECRET is not in the brand's .env
    const resolved = loadProvider('public-fixture-785', omega);

    assert.strictEqual(resolved.clientSecret, undefined, 'an unset CONNECTIONS_<PROVIDER>_CLIENT_SECRET resolves to nothing');

    const exchange = stepContext(PLAIN_PROVIDER, { code: 'auth-code-785', clientSecret: resolved.clientSecret });

    await defaultExchange.call(PLAIN_PROVIDER, exchange.context);

    const exchangeBody = postedBody(exchange.calls[0]);

    assert.strictEqual('client_secret' in exchangeBody, false, 'the KEY is absent from the exchange, not present and empty');
    assert.strictEqual(exchangeBody.client_id, 'client-id-771', 'the client id still rides: that is what a public client identifies with');
    assert.strictEqual(exchangeBody.code, 'auth-code-785', 'and the code');

    const refresh = stepContext(PLAIN_PROVIDER, { clientSecret: resolved.clientSecret, token: { refresh_token: 'stored-refresh-785' } });

    await defaultRefresh.call(PLAIN_PROVIDER, refresh.context);

    assert.strictEqual('client_secret' in postedBody(refresh.calls[0]), false, 'and absent from the refresh too: the same client, the same registration');

    // A brand's `.env` writes an empty value as KEY="", which is the same
    // "no secret" as the key never being there
    const empty = stepContext(PLAIN_PROVIDER, { code: 'auth-code-785', clientSecret: '' });

    await defaultExchange.call(PLAIN_PROVIDER, empty.context);

    assert.strictEqual('client_secret' in postedBody(empty.calls[0]), false, 'an empty secret is no secret');
  });

  // The public-client flow in full: no secret to send, and the PKCE verifier
  // is what proves the exchange in its place.
  test('a-public-pkce-client-proves-the-exchange-with-the-verifier', async () => {
    const pkce = generatePkcePair();
    const { context, calls } = stepContext(PKCE_PROVIDER, { pkce, code: 'auth-code-785', clientSecret: undefined });

    await defaultExchange.call(PKCE_PROVIDER, context);

    const body = postedBody(calls[0]);

    assert.strictEqual('client_secret' in body, false, 'no secret rides: the brand has none');
    assert.strictEqual(body.code_verifier, pkce.verifier, 'and the verifier does, which is what stands in for it');
    assert.strictEqual(body.client_id, 'client-id-771', 'beside the client id');
    assert.strictEqual(body.grant_type, 'authorization_code', 'on the same grant as any other client');
  });

  // The other half: a CONFIDENTIAL client's request may not change
  // by a byte; every provider the lane already serves posts these exact
  // bodies today.
  test('a-confidential-clients-bodies-are-unchanged', async () => {
    const exchange = stepContext(PLAIN_PROVIDER, { code: 'auth-code-785' });

    await defaultExchange.call(PLAIN_PROVIDER, exchange.context);

    assert.strictEqual(exchange.calls[0].options.body.toString(), 'client_id=client-id-771&client_secret=client-secret-771&grant_type=authorization_code&redirect_uri=https%3A%2F%2Fbrand.test%2Fconnections%2Fcallback&code=auth-code-785', 'the exchange body, field for field and in order');

    const refresh = stepContext(PLAIN_PROVIDER, { token: { refresh_token: 'stored-refresh-785' } });

    await defaultRefresh.call(PLAIN_PROVIDER, refresh.context);

    assert.strictEqual(refresh.calls[0].options.body.toString(), 'client_id=client-id-771&client_secret=client-secret-771&grant_type=refresh_token&refresh_token=stored-refresh-785', 'and the refresh body');
  });

  test('an-override-runs-as-a-method-and-its-answer-is-the-one-used', async function () {
    const seen = {};

    const provider = {
      ...PLAIN_PROVIDER,
      provider: 'override-fixture',
      authorize(context) {
        seen.authorizeThis = this;
        seen.authorizeContext = context;
        // `this.urls.*` is the shape every shipped provider already uses
        return `${this.urls.authorize}?custom=1`;
      },
      async exchange() {
        seen.exchangeThis = this;
        return { access_token: 'from-the-override' };
      },
      async refresh() {
        seen.refreshThis = this;
        return { access_token: 'refreshed-by-the-override' };
      },
      async revoke() {
        seen.revokeThis = this;
      },
    };

    const { context, calls } = stepContext(provider, { code: 'auth-code-771', token: { access_token: 'a', refresh_token: 'r' } });

    const url = await runStep(provider, 'authorize', context);
    const exchanged = await runStep(provider, 'exchange', context);
    const refreshed = await runStep(provider, 'refresh', context);

    await runStep(provider, 'revoke', context);

    assert.strictEqual(url, 'https://provider.test/authorize?custom=1', "the override's URL is the one used");
    assert.strictEqual(exchanged.access_token, 'from-the-override', "the override's token response is the one used");
    assert.strictEqual(refreshed.access_token, 'refreshed-by-the-override', "the override's refresh is the one used");
    assert.strictEqual(calls.length, 0, 'and no default ran behind it');

    assert.strictEqual(seen.authorizeThis, provider, '`this` is the provider module, so this.urls.* works');
    assert.strictEqual(seen.exchangeThis, provider, 'the exchange too');
    assert.strictEqual(seen.refreshThis, provider, 'the refresh');
    assert.strictEqual(seen.revokeThis, provider, 'and the revoke');
    assert.strictEqual(seen.authorizeContext.provider, provider, 'the context carries the module, so an override never needs `this`');
    assert.strictEqual(seen.authorizeContext.providerName, 'override-fixture', 'and the name it was loaded by');
    assert.strictEqual(seen.authorizeContext.uid, 'user-793', 'and the user the connect is for');

    // A provider that overrides nothing runs the defaults through the SAME call
    const url2 = await runStep(PLAIN_PROVIDER, 'authorize', stepContext(PLAIN_PROVIDER).context);

    assert.match(url2, /^https:\/\/provider\.test\/authorize\?/, 'no override means the default step');
  });

  test('a-brand-provider-file-wins-over-the-package-one', async () => {
    const shape = "urls: { authorize: 'https://brand.test/a', token: 'https://brand.test/t' }, async identity() { return { id: 'x' }; }";

    const omega = brandOmega({
      google: `export default { provider: 'google', name: 'Brand Google', ${shape} };`,
      'house-provider': `export default { provider: 'house-provider', name: 'House', ${shape} };`,
    });

    const shadowed = loadProvider('google', omega);

    assert.strictEqual(shadowed.connectionProvider.name, 'Brand Google', "the brand's own file wins for a name the package also ships");

    const brandOnly = loadProvider('house-provider', omega);

    assert.strictEqual(brandOnly.connectionProvider.name, 'House', 'a provider only the brand has loads');

    const packaged = loadProvider('google', BARE_BRAND);

    assert.strictEqual(packaged.connectionProvider.name, 'Google', 'with no brand file, the package provider still loads');

    const noBrand = loadProvider('discord', null);

    assert.strictEqual(noBrand.connectionProvider.provider, 'discord', 'and a caller with no omega reads the package dir alone');
  });

  test('a-module-exports-brand-provider-is-refused-naming-the-file-and-the-es-module-form', async () => {
    const omega = brandOmega({
      'old-form-provider': "module.exports = { provider: 'old-form-provider', name: 'Old Form', urls: { authorize: 'https://brand.test/a', token: 'https://brand.test/t' }, async identity() { return { id: 'x' }; } };",
    });

    let thrown = null;

    try {
      loadProvider('old-form-provider', omega);
    } catch (e) {
      thrown = e;
    }

    assert.ok(thrown, 'the old form is refused, never loaded');
    assert.ok(thrown.message.includes('old-form-provider.js must be an ES module with one default export (export default { ... })'), 'the refusal names the file and the form it must take');
    assert.strictEqual(thrown.message.includes(omega.cwd), false, `by its basename, never the deployed path: ${thrown.message}`);
  });

  test('an-unknown-provider-is-still-the-same-400', async () => {
    const omega = BARE_BRAND;

    const unknown = loadProvider('not-a-provider', omega);

    assert.strictEqual(unknown.error.code, 400, 'the code the route answers');
    assert.strictEqual(unknown.error.message, 'Unknown connection provider: not-a-provider', 'and the message it has always answered');

    const traversal = loadProvider('../../../../etc/passwd', omega);

    assert.strictEqual(traversal.error.code, 400, 'a name that could escape the directory is just unknown');
  });

  test('a-provider-file-missing-its-shape-fails-loudly-at-load', async () => {
    const identity = "async identity() { return { id: 'x' }; }";

    const omega = brandOmega({
      'no-authorize': `export default { provider: 'no-authorize', urls: { token: 'https://brand.test/t' }, ${identity} };`,
      'no-token': `export default { provider: 'no-token', urls: { authorize: 'https://brand.test/a' }, ${identity} };`,
      'no-identity': "export default { provider: 'no-identity', urls: { authorize: 'https://brand.test/a', token: 'https://brand.test/t' } };",
      'bad-pkce': `export default { provider: 'bad-pkce', pkce: 'plain', urls: { authorize: 'https://brand.test/a', token: 'https://brand.test/t' }, ${identity} };`,
    });

    const expected = [
      ['no-authorize', 'urls.authorize'],
      ['no-token', 'urls.token'],
      ['no-identity', 'identity()'],
      ['bad-pkce', 'pkce'],
    ];

    for (const [name, missing] of expected) {
      let thrown = null;

      try {
        loadProvider(name, omega);
      } catch (e) {
        thrown = e;
      }

      assert.ok(thrown, `${name} is a broken provider, not an unknown one: it throws`);
      assert.strictEqual(thrown.message.includes(`${name}.js`), true, `the message names the file: ${thrown.message}`);
      assert.strictEqual(thrown.message.includes(missing), true, `and the missing field: ${thrown.message}`);
      assert.strictEqual(thrown.message.includes(omega.cwd), false, `never the deployed path, which is not a caller's to see: ${thrown.message}`);
    }
  });

  // The verifier is a ONE-TIME secret, cleared on every path: an exchange
  // that fails (or an identity check that throws, or a provider answering no
  // refresh_token) must not leave it in `usage/<uid>` to replay the code.
  test('a-failing-exchange-still-clears-the-one-time-session', async () => {
    const uid = 'user-771';
    const providerName = 'failing-exchange';
    const providers = {
      [providerName]: [
        'export default {',
        `  provider: '${providerName}',`,
        "  name: 'Failing Exchange',",
        "  urls: { authorize: 'https://brand.test/a', token: 'https://brand.test/t' },",
        "  pkce: 'S256',",
        "  async exchange() { throw new Error('the provider said no'); },",
        "  async identity() { return { id: 'x' }; },",
        '};',
      ].join('\n'),
    };
    const { ctx, all, answered } = await connectionsLane({
      providers,
      docs: { [`usage/${uid}`]: { connections: { [providerName]: { csrf: 'csrf-771', verifier: 'verifier-771', createdAt: Date.now() } } } },
    });

    const encryptedState = encryptState({ provider: providerName, uid, csrf: 'csrf-771', ts: Date.now() });

    await postRoute({ ctx, user: {}, data: { code: 'auth-code-771', encryptedState } });

    const response = answered();

    assert.strictEqual(response.options.code, 500, 'the exchange failure is still reported');
    assert.strictEqual(response.message.includes('Token exchange failed'), true, `with its own message: ${response.message}`);
    assert.deepStrictEqual([...await all()], [[`usage/${uid}`, { connections: {} }]], 'the one-time session was cleared even though the exchange failed, and nothing was recorded on the user: there was no token to record');
  });

  const LINKING_UID = 'user-linking';
  const TURN_OFF = "await context.omega.firebase.admin.firestore().collection('users').doc(context.uid).update({ 'auth.disabled': true });";

  /**
   * The last call of a connect that was begun. The encrypted state alone names its person, for ten minutes.
   * @param {object} options
   * @param {object} [options.record] - The person's record
   * @param {string[]} [options.people] - Who has an account in Firebase
   * @param {string} [options.meanwhile] - What happens while the provider answers, as code of its `identity` step
   * @returns {Promise<{ status: number, text: string, stored: object|undefined }>} The answer, and the record after it
   */
  async function lastCall({ record, people = [LINKING_UID], meanwhile = '' }) {
    const { omega, read } = await connectionsLane({
      people,
      providers: {
        linking: [
          'export default {',
          "  provider: 'linking',",
          "  name: 'Linking',",
          "  urls: { authorize: 'https://brand.test/a', token: 'https://brand.test/t' },",
          "  async exchange() { return { access_token: 'access-new', refresh_token: 'refresh-new', token_type: 'Bearer', expires_in: 3600, scope: 'identify' }; },",
          `  async identity(context) { ${meanwhile} return { id: 'x' }; },`,
          '};',
        ].join('\n'),
      },
      docs: {
        ...(record && { [`users/${LINKING_UID}`]: record }),
        [`usage/${LINKING_UID}`]: { connections: { linking: { csrf: 'csrf-one', verifier: null, createdAt: Date.now() } } },
      },
    });
    const answer = await serveOnce((req, res) => dispatch(omega, req, res), {
      path: '/omega/user/connections',
      method: 'POST',
      body: { code: 'auth-code', encryptedState: encryptState({ provider: 'linking', uid: LINKING_UID, csrf: 'csrf-one', ts: Date.now() }) },
    });

    return { ...answer, stored: await read(`users/${LINKING_UID}`) };
  }

  for (const [when, { disabled, meanwhile }] of Object.entries({
    'before-its-last-call': { disabled: true },
    'while-the-provider-answers-that-call': { disabled: false, meanwhile: TURN_OFF },
  })) {
    test(`a-connect-whose-account-is-turned-off-${when}-is-a-401-and-stores-no-connection`, async () => {
      const { status, text, stored } = await lastCall({ record: { auth: { uid: LINKING_UID, disabled } }, meanwhile });

      assert.strictEqual(status, 401, text);
      assert.ok(text.startsWith('This account has been disabled. Please contact support.'), text);
      assert.deepStrictEqual(stored, { auth: { uid: LINKING_UID, disabled: true } });
    });
  }

  test('a-connect-whose-account-is-gone-from-firebase-is-a-404-and-makes-no-record', async () => {
    const { status, text, stored } = await lastCall({ people: [] });

    assert.strictEqual(status, 404, text);
    assert.ok(text.startsWith('User not found'), text);
    assert.strictEqual(stored, undefined);
  });

  test('twitch-identifies-against-helix-with-the-client-id-from-the-context', async () => {
    identityCalls.length = 0;
    identityResponse = { data: [{ id: 'twitch-1', login: 'ianwieds', email: 'buyer@example.com' }] };

    assert.strictEqual(twitch.pkce, undefined, 'Twitch is a plain authorization-code provider');
    assert.strictEqual(typeof twitch.urls.authorize, 'string', 'it declares an authorize url');

    // The credentials ride the context, resolved once by the lane: the stale
    // env value this process holds must not be able to reach the call.
    const identity = await twitch.identity({
      ctx: stepCtx,
      uid: 'user-771',
      clientId: 'twitch-client-771',
      token: { access_token: 'access-771', token_type: 'Bearer' },
      fetch: require('wonderful-fetch'),
    });

    assert.strictEqual(identity.id, 'twitch-1', "the helix payload's user is the identity, not the envelope");
    assert.strictEqual(identity.login, 'ianwieds', 'with its fields intact');
    assert.strictEqual(identityCalls[0].url, 'https://api.twitch.tv/helix/users', 'the users endpoint');
    assert.strictEqual(identityCalls[0].options.headers['Client-Id'], 'twitch-client-771', "Twitch requires the app id beside the token, and it is the CONTEXT's");
    assert.strictEqual(identityCalls[0].options.headers.authorization, 'Bearer access-771', 'and the bearer token');
  });

  test('kick-revokes-at-its-own-endpoint-and-stringifies-its-user-id', async () => {
    identityCalls.length = 0;
    identityResponse = {};

    assert.strictEqual(kick.pkce, 'S256', 'Kick is OAuth 2.1: PKCE is not optional there');

    await kick.revoke({
      ctx: stepCtx,
      clientId: 'kick-client-771',
      clientSecret: 'kick-secret-771',
      token: { access_token: 'access-771' },
      fetch: require('wonderful-fetch'),
    });

    assert.strictEqual(identityCalls[0].url, kick.urls.revoke, "the provider's own revoke url");
    assert.strictEqual(identityCalls[0].options.method, 'POST', 'as a POST');

    const body = Object.fromEntries(new URLSearchParams(identityCalls[0].options.body));

    assert.strictEqual(body.token, 'access-771', 'carrying the token');
    assert.strictEqual(body.token_hint_type, 'access_token', 'and the hint Kick wants beside it');

    // Kick's public API answers `user_id` as a NUMBER, and the route matches
    // on a string id
    identityCalls.length = 0;
    identityResponse = { data: [{ user_id: 8675309, name: 'ianwieds', email: 'buyer@example.com' }] };

    const identity = await kick.identity({
      ctx: stepCtx,
      uid: 'user-771',
      token: { access_token: 'access-771', token_type: 'Bearer' },
      fetch: require('wonderful-fetch'),
    });

    assert.strictEqual(identity.id, '8675309', 'the id is the stringified user_id');
    assert.strictEqual(identity.user_id, 8675309, "and Kick's own field is stored as it answered it");
    assert.strictEqual(identityCalls[0].url, 'https://api.kick.com/public/v1/users', 'the users endpoint');
    assert.strictEqual(identityCalls[0].options.headers.authorization, 'Bearer access-771', 'with the bearer token');
  });
});
