/**
 * Google auth tests, the ONE-consent model: union scope list, shared
 * scope-aware token store (it holds what Google gave, and a service whose own
 * scope is missing re-consents instead of 403ing), the headless fail-fast, which
 * level's sign-in is used (the brand's own, else its company's, where a new one
 * goes), the stop for want of a key, what a refused refresh says, and Google's two
 * kinds of no: a permission the sign-in lacks, and a role the person lacks.
 */
const { describe, test, mkTmp, writeTree, ownEnv, applyEnv, captureConsole, captureWrites, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');

const opener = require('@omega.js/devkit/open');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { waitForOutput } = require('@omega.js/devkit/test/prompt-streams');

const { googleScopes } = require('@omega.js/config');
const { REQUIRES } = require('../../../src/config.js');
const { GoogleOAuth2Client, googleTokenStorePath, startAuthUrlReprint, CONSENT_REQUIRED } = require('../../../src/lib/google-auth.js');
const { GOOGLE_TOKEN_URL } = require('../../../src/lib/google-token.js');
const { missingPermissionsOf } = require('../../lib/edge-fixture.js');
const { realFetch } = require('../../lib/routed-fetch.js');

// What each service asks Google for; one sign-in asks for all of it
const SERVICE_SCOPES = {
  cloud: [
    'https://www.googleapis.com/auth/firebase',
    'https://www.googleapis.com/auth/cloud-platform',
    'https://www.googleapis.com/auth/cloud-billing',
    'https://www.googleapis.com/auth/userinfo.email',
  ],
  analytics: ['https://www.googleapis.com/auth/analytics.edit'],
  search: ['https://www.googleapis.com/auth/webmasters', 'https://www.googleapis.com/auth/siteverification'],
  advertising: ['https://www.googleapis.com/auth/adsense.readonly'],
};
const ALL_SCOPES = Object.values(SERVICE_SCOPES).flat();

// The process never says headless, so only a client's own env can, and holds no key of the shell's
applyEnv(['OMEGA_NON_INTERACTIVE', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']);

function tmpStore(tokens) {
  const dir = mkTmp('omega-google-auth-');
  const storePath = path.join(dir, 'tokens.json');
  if (tokens) {
    fs.writeFileSync(storePath, JSON.stringify(tokens));
  }
  return storePath;
}

/** A client over <storePath>, working for the `service` it is given, or for every one of them. */
function client(storePath, { env = process.env, ...options } = {}) {
  return new GoogleOAuth2Client({
    clientId: 'x',
    clientSecret: 'y',
    tokenStorePath: storePath,
    env,
    ...options,
  });
}

/** A client on a headless run's env, so a consent it needs is an error. */
function headlessClient(storePath, options) {
  return client(storePath, { ...options, env: ownEnv({ OMEGA_NON_INTERACTIVE: '1' }) });
}

// ═══ One consent session per run + the stable-line reprint (the live
// run burned three loopback urls in six minutes, and the human was still
// reading the first one, dead by the time it was clicked) ═══

/** A client whose browser flow is the injected fake (the one network seam). */
function flowClient(storePath, flow) {
  class TestClient extends GoogleOAuth2Client {
    performOAuth2Flow() {
      return flow();
    }
  }
  return new TestClient({ clientId: 'x', clientSecret: 'y', tokenStorePath: storePath });
}

// ═══ Permission-seam diagnostics: a manage identity with no role on the project
// gets an error that names the cause, never the raw 403 ═══

function stubFetch(t, response) {
  t.mock.method(global, 'fetch', async () => ({
    ok: response.ok,
    status: response.status,
    headers: { get: () => null },
    json: async () => response.body,
  }));
}

function cachedStore(extra = {}) {
  return tmpStore({
    access_token: 'cached-token',
    refresh_token: 'r',
    expiry: Date.now() + 3_600_000,
    scopes: [...ALL_SCOPES],
    ...extra,
  });
}

// ═══ Which level's sign-in: the brand's own, else its company's ═══

const SIGN_IN_REL = path.join('.omega', 'auth', 'google-tokens.json');

/** A whole sign-in named for the level holding it, its token good for an hour unless <extra> says otherwise. */
function signInOf(level, extra = {}) {
  return { access_token: `${level}-token`, refresh_token: `${level}-refresh`, expiry: Date.now() + 3_600_000, scopes: [...ALL_SCOPES], ...extra };
}

/** A brand and its company's folder, `held` a sign-in per level that has one: `{ brand, company }`. */
function stageLevels(held = {}) {
  const root = writeTree(Object.fromEntries(Object.entries(held).map(([level, tokens]) => [path.join(level, SIGN_IN_REL), JSON.stringify(tokens)])), 'omega-google-levels-');
  return { brandRoot: path.join(root, 'brand'), companyRoot: path.join(root, 'company') };
}

/** The sign-in a level holds now, null for none. */
function savedAt(root) {
  const file = path.join(root, SIGN_IN_REL);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** Google's token address answers <tokens> for the rest of the case, every scope given unless they say; any other address is asked for real. */
function answerTokens(t, tokens) {
  const answer = { scope: ALL_SCOPES.join(' '), ...tokens };
  t.mock.method(global, 'fetch', async (url, init) => (url === GOOGLE_TOKEN_URL ? Response.json(answer) : realFetch(url, init)));
}

/** What <auth> answers once a person in a terminal has agreed to <scopes>, and Google sent the browser back with a code. */
async function signInAtTerminal(t, auth, scopes = ALL_SCOPES) {
  answerTokens(t, { access_token: 'signed-in', refresh_token: 'r', expires_in: 3600, scope: scopes.join(' ') });
  t.mock.method(opener, 'openExternal', async (url) => {
    fetch(`${new URL(url).searchParams.get('redirect_uri')}?code=fixture-code`).catch(() => {});
    return true;
  });
  const tty = openTtyPrompt();
  try {
    const signIn = auth.getAccessToken();
    await tty.answer('Press Enter', '\r', SPAWN_TIMEOUT);
    return await signIn;
  } finally {
    tty.close();
  }
}

// The boxes of an owner who left the AdSense one empty
const NO_ADSENSE = ALL_SCOPES.filter((scope) => !scope.includes('adsense'));

// Each service as far as its first call to Google; cloud makes one before any operation
const FIRST_CALLS = {
  cloud: { service: require('../../../src/services/cloud/index.js'), operations: [] },
  analytics: { service: require('../../../src/services/analytics/index.js'), operations: [{ name: 'google-streams', ensure: true }] },
  advertising: { service: require('../../../src/services/advertising/index.js'), operations: [{ name: 'sites', ensure: true }] },
};

const SERVICES_CONFIG = {
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  cloud: { provider: 'firebase', shared: true, config: { projectId: 'fixture-proj' } },
  analytics: { providers: { google: { propertyId: '123456' } } },
  advertising: { providers: { adsense: { client: 'ca-pub-0000000000000000' } } },
  targets: { web: { type: 'web' } },
};

/** One service of FIRST_CALLS run for a brand, with no terminal: a sign-in it opened would be an error. */
function runToGoogle({ service, operations }, { brandRoot, companyRoot }) {
  const brandConfig = structuredClone(SERVICES_CONFIG);
  return service.run({
    brandId: 'fixture-brand', brandRoot, companyRoot, brandConfig, operations,
    brand: { id: 'fixture-brand', config: brandConfig, targets: [] }, targets: [],
    options: { dryRun: true, env: ownEnv({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', OMEGA_NON_INTERACTIVE: '1' }) }, serviceData: {},
  });
}

// ═══ A sign-in without its keys, and a refresh Google refuses ═══

/** A sign-in flow that did open ends on its own callback, never in a browser. */
function endOpenedFlow(t) {
  t.mock.method(opener, 'openExternal', async (url) => {
    fetch(`${new URL(url).searchParams.get('redirect_uri')}?error=a_consent_flow_opened`).catch(() => {});
    return true;
  });
}

/** Fails unless <asked> stops for want of <keys> in the .env of <folders>, never as a consent still to come. */
async function assertKeysMissing(asked, keys, folders) {
  await assert.rejects(asked, (error) => {
    assert.strictEqual(error.message, `Google sign-in stopped, Google was not called: no ${keys} in the .env of ${folders}.`);
    assert.notStrictEqual(error.code, CONSENT_REQUIRED);
    return true;
  });
}

// Each service's own client, with a first request of it
const SERVICE_CLIENTS = {
  cloud: { Client: require('../../../src/services/cloud/lib/firebase-api.js').FirebaseAPI, ask: (api) => api.listProjects() },
  analytics: { Client: require('../../../src/services/analytics/lib/analytics-api.js').GoogleAnalyticsAPI, ask: (api) => api.listAccounts() },
  search: { Client: require('../../../src/services/search/lib/search-console-api.js').GoogleSearchConsoleAPI, ask: (api) => api.listSites() },
  advertising: { Client: require('../../../src/services/advertising/lib/adsense-api.js').GoogleAdsenseAPI, ask: (api) => api.listAccounts() },
};

/** Google's body for a 403 whose details give <reason>, as every one of its APIs answers it. */
const googleSays = (reason, message) => ({
  error: { code: 403, message, status: 'PERMISSION_DENIED', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'googleapis.com' }] },
});

// A call for each box of the sign-in but the account's email: the box as Google shows it, and its scope
const SCOPE_CALLS = [
  { service: 'cloud', ask: (api) => api.listProjects(), name: 'View and administer all your Firebase data and settings', scope: 'firebase' },
  { service: 'cloud', ask: (api) => api.probeProjectAccess('fixture-proj'), name: 'See, edit, configure, and delete your Google Cloud data', scope: 'cloud-platform' },
  { service: 'cloud', ask: (api) => api.listBillingAccounts(), name: 'View and manage your Google Cloud Platform billing accounts', scope: 'cloud-billing' },
  { service: 'analytics', ask: (api) => api.listAccounts(), name: 'Edit Google Analytics management entities', scope: 'analytics.edit' },
  { service: 'search', ask: (api) => api.listSites(), name: 'View and manage Search Console data for your verified sites', scope: 'webmasters' },
  { service: 'search', ask: (api) => api.getVerificationToken('fixture-brand.test'), name: 'Manage the list of sites and domains you control', scope: 'siteverification' },
  { service: 'advertising', ask: (api) => api.listAccounts(), name: 'View your AdSense data', scope: 'adsense.readonly' },
];

/**
 * A run-out sign-in renewed with no terminal, Google's token address answering by <answer>:
 * its file, everything printed, the refresh line of it, and the error the run ends on.
 */
async function refusedRefresh(t, answer, options) {
  const file = tmpStore(signInOf('company', { expiry: 1 }));
  const printed = captureConsole(t, ['log', 'info', 'warn', 'error']);
  t.mock.method(global, 'fetch', async () => answer());
  const error = await headlessClient(file, options).getAccessToken().then(() => assert.fail('the refresh was not refused'), (failure) => failure);
  return { file, printed, line: printed.find((text) => text.includes('Token refresh failed')), error };
}

describe('google-auth', () => {
  test('google-auth: each service asks for its own scopes, a service without Google for none, and one sign-in for all eight', () => {
    for (const service of Object.keys(REQUIRES)) {
      assert.deepStrictEqual([...googleScopes(service)].sort(), [...(SERVICE_SCOPES[service] || [])].sort(), service);
    }
    assert.deepStrictEqual([...googleScopes()].sort(), [...ALL_SCOPES].sort());
  });

  test('google-auth: cloud, analytics and advertising each call Google with the company\'s token when the brand has no sign-in', async (t) => {
    captureConsole(t);
    const { mock } = t.mock.method(global, 'fetch', async () => Response.json({}));

    for (const [name, call] of Object.entries(FIRST_CALLS)) {
      mock.resetCalls();

      await runToGoogle(call, stageLevels({ company: signInOf('company') }));

      const callers = new Set(mock.calls.map(({ arguments: [, init] }) => init.headers.Authorization));
      assert.deepStrictEqual([...callers], ['Bearer company-token'], name);
    }
  });

  test('google-auth: a brand\'s sign-in that will not renew is named by its file, with the company\'s to use instead only when there is one', async (t) => {
    const lines = captureConsole(t);
    t.mock.method(global, 'fetch', async () => Response.json({ error: 'invalid_grant' }));
    const brand = signInOf('brand', { expiry: 1 });
    // The run ends on the missing sign-in, for cloud with a throw: the line before it is what is read
    const refusedLine = async (call, levels) => {
      lines.length = 0;
      await Promise.allSettled([runToGoogle(call, levels)]);
      return lines.find((line) => line.includes('Token refresh failed'));
    };

    // Whose token search asks with is search.test.js's; the line is the same for all four
    const search = { service: require('../../../src/services/search/index.js'), operations: [{ name: 'property', ensure: true }] };
    for (const [name, call] of Object.entries({ ...FIRST_CALLS, search })) {
      const both = stageLevels({ brand, company: signInOf('company') });
      const line = await refusedLine(call, both);
      assert.ok(line.includes(path.join(both.brandRoot, SIGN_IN_REL)), `${name}: ${line}`);
      assert.ok(line.includes(`delete it and rerun to use the company's (${path.join(both.companyRoot, SIGN_IN_REL)})`), `${name}: ${line}`);

      const alone = stageLevels({ brand });
      const aloneLine = await refusedLine(call, alone);
      assert.ok(aloneLine.includes(path.join(alone.brandRoot, SIGN_IN_REL)), `${name}: ${aloneLine}`);
      assert.ok(!aloneLine.includes('delete it'), `${name}: ${aloneLine}`);
    }
  });

  test('google-auth: one sign-in is saved for the company, and a second brand of it gets a token with none', async (t) => {
    const { brandRoot, companyRoot } = stageLevels();
    captureConsole(t);

    assert.strictEqual(await signInAtTerminal(t, client(googleTokenStorePath({ brandRoot, companyRoot }))), 'signed-in');
    assert.strictEqual(savedAt(companyRoot).access_token, 'signed-in');
    assert.strictEqual(savedAt(brandRoot), null);

    const second = stageLevels();
    assert.strictEqual(await headlessClient(googleTokenStorePath({ brandRoot: second.brandRoot, companyRoot })).getAccessToken(), 'signed-in');
  });

  // A run hands null for no company, and for one that is not on this machine
  test('google-auth: with no company the sign-in is saved in the brand', () => {
    const { brandRoot } = stageLevels();

    client(googleTokenStorePath({ brandRoot, companyRoot: null })).saveTokens(signInOf('new'));

    assert.strictEqual(savedAt(brandRoot).access_token, 'new-token');
  });

  test('google-auth: a run-out company token is renewed in the company\'s file, and the brand still holds none', async (t) => {
    const { brandRoot, companyRoot } = stageLevels({ company: signInOf('company', { expiry: 1 }) });
    answerTokens(t, { access_token: 'renewed', expires_in: 3600 });

    assert.strictEqual(await headlessClient(googleTokenStorePath({ brandRoot, companyRoot })).getAccessToken(), 'renewed');

    const { access_token, refresh_token } = savedAt(companyRoot);
    assert.deepStrictEqual({ access_token, refresh_token }, { access_token: 'renewed', refresh_token: 'company-refresh' });
    assert.strictEqual(savedAt(brandRoot), null);
  });

  test('google-auth: a brand\'s own run-out token is renewed in the brand\'s file, and the company\'s is as it was', async (t) => {
    const company = signInOf('company');
    const { brandRoot, companyRoot } = stageLevels({ brand: signInOf('brand', { expiry: 1 }), company });
    answerTokens(t, { access_token: 'renewed', expires_in: 3600 });

    assert.strictEqual(await headlessClient(googleTokenStorePath({ brandRoot, companyRoot })).getAccessToken(), 'renewed');

    assert.strictEqual(savedAt(brandRoot).access_token, 'renewed');
    assert.deepStrictEqual(savedAt(companyRoot), company);
  });

  test('google-auth: a brand\'s own sign-in that lacks an access is still the one used, so the brand is asked again', async (t) => {
    captureConsole(t);
    const { brandRoot, companyRoot } = stageLevels({ brand: signInOf('brand', { scopes: ALL_SCOPES.slice(1) }), company: signInOf('company') });

    await assert.rejects(headlessClient(googleTokenStorePath({ brandRoot, companyRoot })).getAccessToken(), { code: CONSENT_REQUIRED });
  });

  test('google-auth: cached token with the full scope grant serves without any flow', async () => {
    const storePath = tmpStore({
      access_token: 'cached-token',
      refresh_token: 'r',
      expiry: Date.now() + 3_600_000,
      scopes: [...ALL_SCOPES],
    });

    const token = await client(storePath).getAccessToken();
    assert.strictEqual(token, 'cached-token');
  });

  test('google-auth: a pre-union store (no scopes recorded) re-consents instead of 403ing forever', async () => {
    const storePath = tmpStore({
      access_token: 'legacy-token',
      refresh_token: 'r',
      expiry: Date.now() + 3_600_000,
    });

    // Headless, so the re-consent surfaces as the fail-fast error, proving
    // the cached-but-underscoped token was NOT accepted
    await assert.rejects(headlessClient(storePath).getAccessToken(), { message: /Google consent required/ });
  });

  test('google-auth: a subset grant re-consents too', async () => {
    const storePath = tmpStore({
      access_token: 'narrow-token',
      refresh_token: 'r',
      expiry: Date.now() + 3_600_000,
      scopes: ['https://www.googleapis.com/auth/firebase'],
    });

    await assert.rejects(headlessClient(storePath).getAccessToken(), { message: /Google consent required/ });
  });

  test('google-auth: the headless consent throw is CODED — a pending human gate, not a failure', async () => {
    assert.strictEqual(typeof CONSENT_REQUIRED, 'string', 'the code is exported so the runner can match on it');

    const storePath = tmpStore({
      access_token: 'legacy-token',
      refresh_token: 'r',
      expiry: Date.now() + 3_600_000,
    });

    await assert.rejects(headlessClient(storePath).getAccessToken(), (error) => {
      assert.strictEqual(error.code, CONSENT_REQUIRED, 'the walk classes it by code, never by message sniffing');
      const [, asked = ''] = /^Google consent required \(scopes: ([^)]+)\)/.exec(error.message) || [];
      assert.deepStrictEqual(asked.split(', ').toSorted(), ALL_SCOPES.toSorted(), error.message);
      assert.match(error.message, /run the service once interactively/);
      return true;
    });
  });

  test('google-auth: the client\'s own env says headless, so no consent opens though stdout is a terminal', async (t) => {
    // Only the process has a stdout, and `t.mock.property` refuses a property a piped one lacks
    const { isTTY } = process.stdout;
    process.stdout.isTTY = true;
    t.after(() => { process.stdout.isTTY = isTTY; });
    endOpenedFlow(t);

    await assert.rejects(headlessClient(tmpStore(null)).getAccessToken(), { code: CONSENT_REQUIRED });
  });

  test('google-auth: with no client id a run-out sign-in is never sent to Google, and the error names the key and both folders', async (t) => {
    const roots = stageLevels({ company: signInOf('company', { expiry: 1 }) });
    const printed = captureConsole(t, ['log', 'info', 'warn', 'error']);
    const { mock } = t.mock.method(global, 'fetch', async () => Response.json({ error: 'invalid_client' }, { status: 401 }));

    const asked = headlessClient(googleTokenStorePath(roots), { ...roots, clientId: undefined }).getAccessToken();

    await assertKeysMissing(asked, 'GOOGLE_CLIENT_ID', `${roots.brandRoot} or ${roots.companyRoot}`);
    assert.strictEqual(mock.callCount(), 0);
    assert.deepStrictEqual(printed.filter((line) => line.includes('Token refresh failed')), []);
  });

  test('google-auth: with a client id and no secret the error names the secret alone', async () => {
    const roots = stageLevels();

    const asked = headlessClient(googleTokenStorePath(roots), { ...roots, clientSecret: undefined }).getAccessToken();

    await assertKeysMissing(asked, 'GOOGLE_CLIENT_SECRET', `${roots.brandRoot} or ${roots.companyRoot}`);
  });

  test('google-auth: with neither key a terminal is shown no sign-in address', async (t) => {
    const roots = stageLevels();
    const tty = openTtyPrompt();
    t.after(() => tty.close());
    // The Enter an opened flow waits for
    tty.streams.input.write('\r');
    endOpenedFlow(t);
    const printed = captureConsole(t, ['log', 'info', 'warn', 'error']);

    const asked = client(googleTokenStorePath(roots), { ...roots, clientId: undefined, clientSecret: undefined }).getAccessToken();

    await assertKeysMissing(asked, 'GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET', `${roots.brandRoot} or ${roots.companyRoot}`);
    assert.deepStrictEqual([...printed, tty.streams.getRendered()].filter((text) => text.includes('accounts.google.com')), []);
  });

  test('google-auth: a sign-in that is still good stops too when the client id is missing', async () => {
    const roots = stageLevels({ company: signInOf('company') });

    const asked = headlessClient(googleTokenStorePath(roots), { ...roots, clientId: undefined }).getAccessToken();

    await assertKeysMissing(asked, 'GOOGLE_CLIENT_ID', `${roots.brandRoot} or ${roots.companyRoot}`);
  });

  test('google-auth: with no company folder the missing key is looked for in the brand alone', async () => {
    const { brandRoot } = stageLevels();

    const asked = headlessClient(googleTokenStorePath({ brandRoot, companyRoot: null }), { brandRoot, companyRoot: null, clientId: undefined }).getAccessToken();

    await assertKeysMissing(asked, 'GOOGLE_CLIENT_ID', brandRoot);
  });

  test('google-auth: each of the four services\' clients stops its first request for want of the keys, naming both folders', async (t) => {
    const { mock } = t.mock.method(global, 'fetch', async () => Response.json({}));

    for (const { Client, ask } of Object.values(SERVICE_CLIENTS)) {
      const roots = stageLevels({ company: signInOf('company') });
      const api = new Client({ env: ownEnv({ OMEGA_NON_INTERACTIVE: '1' }), tokenStorePath: googleTokenStorePath(roots), ...roots });

      await assertKeysMissing(ask(api), 'GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET', `${roots.brandRoot} or ${roots.companyRoot}`);
    }

    assert.strictEqual(mock.callCount(), 0);
  });

  test('google-auth: a refresh Google refuses prints Google\'s own error and description, and the sign-in file', async (t) => {
    const { file, line } = await refusedRefresh(t, () => Response.json({ error: 'invalid_client', error_description: 'The OAuth client was not found.' }, { status: 401 }));

    assert.ok(line.includes(`Token refresh failed, need to re-authenticate: Google answered invalid_client, "The OAuth client was not found." (sign-in file: ${file})`), line);
  });

  test('google-auth: a refusal with no description prints the error alone', async (t) => {
    const { file, line } = await refusedRefresh(t, () => Response.json({ error: 'invalid_grant' }, { status: 400 }));

    assert.ok(line.includes(`Token refresh failed, need to re-authenticate: Google answered invalid_grant (sign-in file: ${file})`), line);
  });

  test('google-auth: a refusal that repeats the request back puts no token and no secret on the line', async (t) => {
    const { refresh_token, access_token } = signInOf('company');
    const answer = () => Response.json({ error: 'invalid_grant', error_description: 'Bad Request', refresh_token, access_token, client_secret: 'fixture-secret' }, { status: 400 });

    const { printed, error } = await refusedRefresh(t, answer, { clientSecret: 'fixture-secret' });

    const said = [...printed, error.message].join('\n');
    assert.deepStrictEqual([refresh_token, access_token, 'fixture-secret'].filter((secret) => said.includes(secret)), []);
  });

  test('google-auth: with no terminal the "Google consent required" error holds Google\'s reason too', async (t) => {
    const { error } = await refusedRefresh(t, () => Response.json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, { status: 400 }));

    assert.strictEqual(error.code, CONSENT_REQUIRED);
    assert.ok(error.message.includes('Google answered invalid_grant, "Token has been expired or revoked."'), error.message);
  });

  test('google-auth: a refresh nothing answered prints the line with no reason', async (t) => {
    const { file, line } = await refusedRefresh(t, () => { throw new TypeError('fetch failed'); });

    assert.ok(line.includes(`Token refresh failed, need to re-authenticate (sign-in file: ${file})`), line);
  });

  test('google-auth: with no browser to open, Enter leaves the sign-in waiting, and its printed address still reaches it', async (t) => {
    // Only the process has a stdout, and `t.mock.property` refuses a property a piped one lacks
    const { isTTY } = process.stdout;
    process.stdout.isTTY = true;
    t.after(() => { process.stdout.isTTY = isTTY; });
    const tty = openTtyPrompt();
    t.after(() => tty.close());
    captureConsole(t, ['log', 'info', 'warn', 'error']);
    captureWrites(t);

    // A PATH with no opener on it, so no browser can start
    const signIn = client(tmpStore(null), { env: ownEnv({ PATH: mkTmp('omega-no-opener-') }) }).getAccessToken();
    const ended = signIn.then(() => 'ended', () => 'ended');
    await waitForOutput(tty.streams, 'Press Enter', SPAWN_TIMEOUT);
    const before = tty.streams.getRendered().length;
    tty.streams.input.write('\r');

    // The failed open prints the address after the Enter
    let address = null;
    await t.waitFor(() => {
      [address] = stripVTControlCharacters(tty.streams.getRendered().slice(before)).match(/https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?[^\s'"]+/) || [];
      assert.ok(address, 'the sign-in address is printed once no browser started');
    }, { timeout: SPAWN_TIMEOUT });
    const pending = new Promise((resolve) => setImmediate(() => resolve('waiting')));
    assert.strictEqual(await Promise.race([ended, pending]), 'waiting', 'the failed open did not end the sign-in');

    // Google sends the person back to the printed address's loopback, here with a refusal
    const answer = await fetch(`${new URL(address).searchParams.get('redirect_uri')}?error=access_denied`);
    assert.ok(answer.status > 0, 'the printed address reaches the waiting sign-in');
    await assert.rejects(signIn, /access_denied/);
  });

  test('google-auth: a box left empty is not saved as given, so the service that needs it asks again and any other runs', async (t) => {
    captureConsole(t);
    const roots = stageLevels();
    const store = googleTokenStorePath(roots);

    await signInAtTerminal(t, client(store, { service: 'analytics' }), NO_ADSENSE);

    assert.deepStrictEqual(savedAt(roots.companyRoot).scopes?.toSorted(), NO_ADSENSE.toSorted());
    assert.strictEqual(await headlessClient(store, { service: 'analytics' }).getAccessToken(), 'signed-in');
    await assert.rejects(headlessClient(store, { service: 'advertising' }).getAccessToken(), { code: CONSENT_REQUIRED });

    await signInAtTerminal(t, client(store, { service: 'advertising' }));

    assert.deepStrictEqual(savedAt(roots.companyRoot).scopes.toSorted(), ALL_SCOPES.toSorted());
  });

  test('google-auth: a renewed sign-in is saved with what Google gives it now', async (t) => {
    const roots = stageLevels({ company: signInOf('company', { expiry: 1 }) });
    answerTokens(t, { access_token: 'renewed', expires_in: 3600, scope: NO_ADSENSE.join(' ') });

    assert.strictEqual(await headlessClient(googleTokenStorePath(roots), { service: 'analytics' }).getAccessToken(), 'renewed');

    assert.deepStrictEqual(savedAt(roots.companyRoot).scopes.toSorted(), NO_ADSENSE.toSorted());
  });

  test('google-auth: a box found empty while the sign-in is renewed, with nobody to sign in again, is in that run\'s summary', async (t) => {
    const roots = stageLevels({ company: signInOf('company', { expiry: 1 }) });
    answerTokens(t, { access_token: 'renewed', expires_in: 3600, scope: NO_ADSENSE.join(' ') });
    const env = ownEnv({ OMEGA_NON_INTERACTIVE: '1' });

    await assert.rejects(client(googleTokenStorePath(roots), { service: 'advertising', env }).getAccessToken(), { code: CONSENT_REQUIRED });

    const missing = missingPermissionsOf(t, env);
    assert.ok(missing.includes('The Google sign-in is missing the permission "View your AdSense data"'), missing);
  });

  test('google-auth: concurrent callers join ONE consent session per run', async () => {
    const storePath = tmpStore(null);
    let flows = 0;
    const releases = [];
    const flow = () => {
      flows += 1;
      return new Promise((resolve) => { releases.push(resolve); });
    };

    const pending = Promise.all([
      flowClient(storePath, flow).getAccessToken(),
      flowClient(storePath, flow).getAccessToken(),
    ]);
    await new Promise(setImmediate);
    // Assert BEFORE releasing: two flows must fail here, not
    // strand the first promise and time the whole file out.
    assert.strictEqual(flows, 1, 'the second service joined the open session instead of minting another url');
    releases.forEach((release) => release('fresh-token'));

    assert.deepStrictEqual(await pending, ['fresh-token', 'fresh-token']);
  });

  test('google-auth: a failed consent session is not replaced by a new url later in the run', async () => {
    const storePath = tmpStore(null);
    let flows = 0;
    const flow = () => {
      flows += 1;
      return Promise.reject(new Error('Authentication timed out'));
    };

    await assert.rejects(flowClient(storePath, flow).getAccessToken(), { message: /Authentication timed out/ });
    await assert.rejects(flowClient(storePath, flow).getAccessToken(), { message: /Authentication timed out/ });

    assert.strictEqual(flows, 1, 'the next service reports the same dead session, it does not open a second one');
  });

  test('google-auth: a completed session releases the run slot so a token gone bad can re-consent', async () => {
    const storePath = tmpStore(null);
    let flows = 0;
    const flow = () => {
      flows += 1;
      return Promise.resolve(`token-${flows}`);
    };

    assert.strictEqual(await flowClient(storePath, flow).getAccessToken(), 'token-1');
    assert.strictEqual(await flowClient(storePath, flow).getAccessToken(), 'token-2');
  });

  test('google-auth: the consent url reprints on a stable line while the flow is open', async () => {
    const lines = [];
    const stop = startAuthUrlReprint('https://accounts.google.com/o/oauth2/v2/auth?client_id=x', {
      intervalMs: 10,
      expiresAt: Date.now() + 300_000,
      log: (line) => lines.push(line),
    });

    await delay(40);
    stop();
    const printedWhileOpen = lines.length;
    await delay(30);

    assert.ok(printedWhileOpen >= 2, `reprinted while waiting (got ${printedWhileOpen} lines)`);
    const printed = lines.join('\n');
    assert.match(printed, /accounts\.google\.com\/o\/oauth2\/v2\/auth\?client_id=x/, 'reprints the live url');
    assert.match(printed, /min left/, 'says how long the url has');
    assert.strictEqual(lines.length, printedWhileOpen, 'stops the moment the flow settles');
  });

  for (const { service, ask, name, scope } of SCOPE_CALLS) {
    test(`google-auth: a call of ${service} Google refuses for want of ${scope} is the line for that box, no advice on roles, and the next run asks for it`, async (t) => {
      const roots = stageLevels({ company: signInOf('company') });
      const env = ownEnv({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', OMEGA_NON_INTERACTIVE: '1' });
      const api = new SERVICE_CLIENTS[service].Client({ env, tokenStorePath: googleTokenStorePath(roots), ...roots });
      t.mock.method(global, 'fetch', async () => Response.json(googleSays('ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'Request had insufficient authentication scopes.'), { status: 403 }));

      await assert.rejects(ask(api), ({ message }) => {
        assert.ok(message.startsWith(`The Google sign-in is missing the permission "${name}": without it omega cannot `), message);
        assert.match(message, /Sign in again and tick every box/);
        assert.match(message, /\(Google said: .*Request had insufficient authentication scopes/);
        assert.doesNotMatch(message, /gcloud|roles\//);
        return true;
      });

      assert.deepStrictEqual(savedAt(roots.companyRoot).scopes.toSorted(), ALL_SCOPES.filter((given) => !given.endsWith(`/${scope}`)).toSorted());
      assert.strictEqual(missingPermissionsOf(t, env).split(`is missing the permission "${name}"`).length - 1, 1);
    });
  }

  test('google-auth: an API that is off keeps Google\'s words alone, with no advice on roles', async (t) => {
    const said = 'Cloud Billing API has not been used in project 1234 before or it is disabled.';
    t.mock.method(global, 'fetch', async () => Response.json(googleSays('SERVICE_DISABLED', said), { status: 403 }));

    await assert.rejects(client(cachedStore({ account_email: 'owner@example.com' })).makeRequest('https://cloudbilling.googleapis.com/v1/projects/omegajs/billingInfo'), { message: `Google API Error: ${said}` });
  });

  for (const [what, body] of [
    ['no reason', { error: { message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } }],
    ['the reason IAM_PERMISSION_DENIED', googleSays('IAM_PERMISSION_DENIED', 'The caller does not have permission')],
  ]) {
    test(`google-auth: a 403 with ${what} names the acting identity, grant command, and re-consent path, and the summary lists nothing`, async (t) => {
      const storePath = cachedStore({ account_email: 'owner@example.com' });
      const env = ownEnv();
      stubFetch(t, { ok: false, status: 403, body });

      await assert.rejects(client(storePath, { env }).makeRequest('https://cloudbilling.googleapis.com/v1/projects/omegajs/billingInfo'), (err) => {
        assert.match(err.message, /The caller does not have permission/, 'keeps the raw API message');
        assert.match(err.message, /acting Google identity: owner@example\.com/, 'names the acting account');
        assert.ok(err.message.includes(storePath), 'names the token store');
        assert.ok(err.message.includes('gcloud projects add-iam-policy-binding omegajs --member=user:owner@example.com --role=roles/owner'), 'gives the exact grant command with the project parsed from the URL');
        assert.match(err.message, /consent as an owning account/, 'offers the re-consent alternative');
        assert.strictEqual(err.status, 'PERMISSION_DENIED');
        return true;
      });
      assert.strictEqual(missingPermissionsOf(t, env), '');
    });
  }

  test('google-auth: non-permission errors stay undecorated', async (t) => {
    const storePath = cachedStore();
    stubFetch(t, {
      ok: false,
      status: 400,
      body: { error: { message: 'Invalid argument', status: 'INVALID_ARGUMENT' } },
    });
    await assert.rejects(client(storePath).makeRequest('https://firebase.googleapis.com/v1beta1/projects/omegajs'), (err) => {
        assert.match(err.message, /Invalid argument/);
        assert.ok(!err.message.includes('acting Google identity'), 'no identity block on non-403s');
        return true;
      });
  });

  test('google-auth: a failed answer carries its HTTP status beside Google\'s word for it, and a request nothing answered has none', async (t) => {
    let answer;
    t.mock.method(global, 'fetch', async () => answer());
    const failure = async (given) => {
      answer = given;
      return client(cachedStore()).makeRequest('https://iam.googleapis.com/v1/projects/omegajs/serviceAccounts').then(() => assert.fail('no failure'), (error) => error);
    };

    const told = await failure(() => Response.json({ error: { message: 'The service is currently unavailable.', status: 'UNAVAILABLE' } }, { status: 503 }));
    assert.deepStrictEqual([told.status, told.httpStatus], ['UNAVAILABLE', 503]);

    const wordless = await failure(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    assert.deepStrictEqual([wordless.status, wordless.httpStatus], [502, 502]);

    const unanswered = await failure(() => { throw new TypeError('fetch failed'); });
    assert.strictEqual(unanswered.httpStatus, undefined);
  });

  test('google-auth: a save that names neither the account nor the scopes keeps those the store holds', () => {
    const storePath = cachedStore({ account_email: 'owner@example.com', scopes: NO_ADSENSE });

    client(storePath).saveTokens({ access_token: 'new-token', refresh_token: 'r', expiry: 456 });

    const written = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    assert.strictEqual(written.access_token, 'new-token');
    assert.strictEqual(written.account_email, 'owner@example.com');
    assert.deepStrictEqual(written.scopes, NO_ADSENSE);
  });
});
