/**
 * Test: routes/user/connections: brand providers, PKCE, and the overridable
 * steps. A BRAND file (`${omega.cwd}/connections/<name>.js`) wins over the
 * package's own; `pkce: 'S256'` is a DECLARATION (RFC 7636 challenge on the
 * authorize URL, verifier on the exchange); `authorize` / `exchange` / `refresh`
 * / `revoke` override the defaults as METHODS on the module; the default
 * `revoke` is the RFC 7009 POST, and no `urls.revoke` answers "unsupported".
 *
 * Pure: the one seam is `context.fetch`, which a case hands a recorder. The
 * identity checks (Twitch, Kick) stand `wonderful-fetch` in through the require
 * cache: the identity APIs are real external services a run never calls.
 */
const path = require('path');
const jetpack = require('fs-jetpack');

// Stand wonderful-fetch in BEFORE the lane is required: `_grant.js` and the
// packaged providers reach it at module load. Restored after the file.
const originalFetchPath = require.resolve('wonderful-fetch');
const originalFetchCacheEntry = require.cache[originalFetchPath];

const identityCalls = [];
let identityResponse = {};

require.cache[originalFetchPath] = {
  id: originalFetchPath,
  filename: originalFetchPath,
  loaded: true,
  exports: async (url, options) => {
    identityCalls.push({ url, options });
    return identityResponse;
  },
};

const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const postRoute = loadHandler(require.resolve('../../../dist/omega/routes/user/connections/post.js'));
const deleteRoute = loadHandler(require.resolve('../../../dist/omega/routes/user/connections/delete.js'));
const twitch = require('../../../dist/omega/routes/user/connections/providers/twitch.js');
const kick = require('../../../dist/omega/routes/user/connections/providers/kick.js');
const spotify = require('../../../dist/omega/routes/user/connections/providers/spotify.js');
const assert = require('node:assert/strict');
const { describe, test, after, withEnv, mkTmp } = require('@omega.js/backend/test');

const {
  generatePkcePair,
  pkceChallenge,
  encryptState,
} = require('../../../dist/omega/routes/user/connections/_state.js');
const {
  defaultAuthorize,
  defaultExchange,
  defaultRefresh,
  defaultRevoke,
  runStep,
  REVOKE_UNSUPPORTED,
} = require('../../../dist/omega/routes/user/connections/_grant.js');
const { loadProvider } = require('../../../dist/omega/routes/user/connections/_providers.js');

function restoreFetch() {
  if (originalFetchCacheEntry) {
    require.cache[originalFetchPath] = originalFetchCacheEntry;
  } else {
    delete require.cache[originalFetchPath];
  }
}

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
    omega: null,
    ctx: { log() {} },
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

/** A throwaway brand provider directory: `${cwd}/connections/<name>.js`. */
function brandDir(files) {
  const dir = mkTmp('omega-connections-771-');

  for (const [name, source] of Object.entries(files)) {
    jetpack.write(path.join(dir, 'connections', `${name}.js`), source);
  }

  return { cwd: dir };
}

/**
 * A Firestore stand-in that records every write — the offline lane has no
 * emulator, and what these cases are about are writes on paths that fail.
 */
function recordingFirestore(usageData) {
  const writes = [];

  const admin = {
    firestore: () => ({
      doc: (docPath) => ({
        get: async () => ({ exists: !!usageData, data: () => usageData }),
        update: async (payload) => writes.push({ verb: 'update', path: docPath, payload }),
        set: async (payload) => writes.push({ verb: 'set', path: docPath, payload }),
      }),
      collection: () => ({ where: () => ({ get: async () => ({ docs: [], size: 0 }) }) }),
    }),
  };

  return { admin, writes };
}

/** The body a step posted, as a plain object. */
function postedBody(call) {
  return Object.fromEntries(new URLSearchParams(call.options.body));
}

describe('Connections grant: brand providers, PKCE, and the overridable steps', () => {
  after(() => {
    restoreFetch();
  });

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

    assert.strictEqual(calls[0].url, 'https://provider.test/token', 'the exchange and the refresh are ONE endpoint (#793)');
    assert.strictEqual(calls[0].options.timeout, 20000, 'and 20s to answer in: a refresh runs while holding the 30s lease ([#783](https://github.com/Omega-JS-Stack/omega/issues/783)), so it may not outlive it');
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
    const omega = brandDir({
      'unrevokable-793': [
        'export default {',
        "  provider: 'unrevokable-793',",
        "  name: 'Unrevokable',",
        "  urls: { authorize: 'https://brand.test/a', token: 'https://brand.test/t' },",
        "  async identity() { return { id: 'x' }; },",
        '};',
      ].join('\n'),
    });

    const { admin, writes } = recordingFirestore(null);

    Object.assign(omega, {
      firebase: { admin },
      project: { websiteUrl: 'https://brand.test' },
      config: { brand: { name: 'Test Brand' } },
    });

    const logged = [];
    const responses = [];
    const ctx = {
      omega,
      metadata: () => ({}),
      log: (...args) => logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')),
      respond: (message, options) => {
        responses.push({ message, options: options || {} });
        return { message, options: options || {} };
      },
    };

    await deleteRoute({
      ctx,
      user: {
        authenticated: true,
        auth: { uid: 'user-793' },
        roles: { admin: false },
        connections: { 'unrevokable-793': { x: { token: { access_token: 'access-793' }, identity: { id: 'x' } } } },
      },
      data: { provider: 'unrevokable-793' },
    });

    assert.strictEqual(responses[0].message.success, true, 'the disconnect succeeds');
    assert.ok(logged.some((line) => line.includes('unsupported')), `and the log says the provider could not be told: ${logged.join(' | ')}`);

    const deleted = writes.find((write) => write.path === 'users/user-793');
    const removed = deleted && (deleted.payload.connections?.['unrevokable-793']?.x ?? deleted.payload['connections.unrevokable-793.x']);

    assert.ok(deleted, 'the record is deleted');
    assert.strictEqual(removed?.methodName, 'FieldValue.delete', `and it is the one account's record that went: ${JSON.stringify(deleted?.payload)}`);
  });

  // A PUBLIC client: Twitch registers one, the brand holds a client id and no
  // secret, and an empty `client_secret=` in the body reads to a token
  // endpoint as a WRONG secret, not as no secret, and it refuses the grant.
  test('a-public-client-sends-no-client_secret-key-at-all', async () => {
    const omega = brandDir({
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
    assert.strictEqual(seen.authorizeContext.uid, 'user-793', 'and the user the connect is for (#793)');

    // A provider that overrides nothing runs the defaults through the SAME call
    const url2 = await runStep(PLAIN_PROVIDER, 'authorize', stepContext(PLAIN_PROVIDER).context);

    assert.match(url2, /^https:\/\/provider\.test\/authorize\?/, 'no override means the default step');
  });

  test('a-brand-provider-file-wins-over-the-package-one', async () => {
    const shape = "urls: { authorize: 'https://brand.test/a', token: 'https://brand.test/t' }, async identity() { return { id: 'x' }; }";

    const omega = brandDir({
      google: `export default { provider: 'google', name: 'Brand Google', ${shape} };`,
      'house-provider': `export default { provider: 'house-provider', name: 'House', ${shape} };`,
    });

    const shadowed = loadProvider('google', omega);

    assert.strictEqual(shadowed.connectionProvider.name, 'Brand Google', "the brand's own file wins for a name the package also ships");

    const brandOnly = loadProvider('house-provider', omega);

    assert.strictEqual(brandOnly.connectionProvider.name, 'House', 'a provider only the brand has loads');

    const packaged = loadProvider('google', { cwd: mkTmp('omega-connections-771-empty-') });

    assert.strictEqual(packaged.connectionProvider.name, 'Google', 'with no brand file, the package provider still loads');

    const noBrand = loadProvider('discord', null);

    assert.strictEqual(noBrand.connectionProvider.provider, 'discord', 'and a caller with no omega reads the package dir alone');
  });

  test('a-module-exports-brand-provider-is-refused-naming-the-file-and-the-es-module-form', async () => {
    const omega = brandDir({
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
    const omega = brandDir({});

    const unknown = loadProvider('not-a-provider', omega);

    assert.strictEqual(unknown.error.code, 400, 'the code the route answers');
    assert.strictEqual(unknown.error.message, 'Unknown connection provider: not-a-provider', 'and the message it has always answered');

    const traversal = loadProvider('../../../../etc/passwd', omega);

    assert.strictEqual(traversal.error.code, 400, 'a name that could escape the directory is just unknown');
  });

  test('a-provider-file-missing-its-shape-fails-loudly-at-load', async () => {
    const identity = "async identity() { return { id: 'x' }; }";

    const omega = brandDir({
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
    const omega = brandDir({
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
    });

    const { admin, writes } = recordingFirestore({
      connections: { [providerName]: { csrf: 'csrf-771', verifier: 'verifier-771', createdAt: Date.now() } },
    });

    Object.assign(omega, {
      firebase: { admin },
      project: { websiteUrl: 'https://brand.test' },
      config: { brand: { name: 'Test Brand' } },
    });

    const responses = [];
    const ctx = {
      omega,
      metadata: () => ({}),
      log() {},
      respond: (message, options) => {
        responses.push({ message, options });
        return { message, options };
      },
      meta: { startTime: { timestamp: 'now', timestampUNIX: 1 } },
    };

    const encryptedState = encryptState({ provider: providerName, uid, csrf: 'csrf-771', ts: Date.now() });

    await postRoute({ ctx, user: {}, data: { action: 'tokenize', code: 'auth-code-771', encryptedState } });

    assert.strictEqual(responses[0].options.code, 500, 'the exchange failure is still reported');
    assert.strictEqual(responses[0].message.includes('Token exchange failed'), true, `with its own message: ${responses[0].message}`);

    const sessionDelete = writes.find((write) => write.path === `usage/${uid}` && write.verb === 'update');

    assert.ok(sessionDelete, 'the one-time session was cleared even though the exchange failed');
    assert.strictEqual(`connections.${providerName}` in sessionDelete.payload, true, 'and it is the provider entry that was deleted');
    assert.strictEqual(writes.some((write) => write.path.startsWith('users/')), false, 'nothing was recorded on the user: there was no token to record');
  });

  test('twitch-identifies-against-helix-with-the-client-id-from-the-context', async () => {
    identityCalls.length = 0;
    identityResponse = { data: [{ id: 'twitch-1', login: 'ianwieds', email: 'buyer@example.com' }] };

    assert.strictEqual(twitch.pkce, undefined, 'Twitch is a plain authorization-code provider');
    assert.strictEqual(typeof twitch.urls.authorize, 'string', 'it declares an authorize url');

    // The credentials ride the context, resolved once by the lane: a stale
    // env value must not be able to reach the call.
    const identity = await withEnv({ CONNECTIONS_TWITCH_CLIENT_ID: 'never-read-793' }, () => twitch.identity({
      ctx: { log() {} },
      uid: 'user-771',
      clientId: 'twitch-client-771',
      token: { access_token: 'access-771', token_type: 'Bearer' },
      fetch: require('wonderful-fetch'),
    }));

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
      ctx: { log() {} },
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
      ctx: { log() {} },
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
