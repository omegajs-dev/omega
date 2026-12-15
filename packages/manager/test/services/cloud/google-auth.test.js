/**
 * Google auth tests, the ONE-consent model: union scope list, shared
 * scope-aware token store (a cached token missing any requested scope
 * re-consents instead of 403ing), and the headless fail-fast.
 */
const { describe, test, mkTmp, ownEnv, applyEnv, captureConsole, captureWrites, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');

const opener = require('@omega.js/devkit/open');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { waitForOutput } = require('@omega.js/devkit/test/prompt-streams');

const { GoogleOAuth2Client, GOOGLE_SCOPES, googleTokenStorePath, startAuthUrlReprint, CONSENT_REQUIRED } = require('../../../src/lib/google-auth.js');

// The process never says headless, so only a client's own env can
applyEnv(['OMEGA_NON_INTERACTIVE']);

function tmpStore(tokens) {
  const dir = mkTmp('omega-google-auth-');
  const storePath = path.join(dir, 'tokens.json');
  if (tokens) {
    fs.writeFileSync(storePath, JSON.stringify(tokens));
  }
  return storePath;
}

function client(storePath, { env = process.env } = {}) {
  return new GoogleOAuth2Client({
    clientId: 'x',
    clientSecret: 'y',
    scopes: GOOGLE_SCOPES,
    tokenStorePath: storePath,
    env,
  });
}

/** A client on a headless run's env, so a consent it needs is an error. */
function headlessClient(storePath) {
  return client(storePath, { env: ownEnv({ OMEGA_NON_INTERACTIVE: '1' }) });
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
  return new TestClient({ clientId: 'x', clientSecret: 'y', scopes: GOOGLE_SCOPES, tokenStorePath: storePath });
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
    scopes: [...GOOGLE_SCOPES],
    ...extra,
  });
}

describe('google-auth', () => {
  test('google-auth: GOOGLE_SCOPES is the manager-wide union, no duplicates', () => {
    const required = [
      'https://www.googleapis.com/auth/firebase',
      'https://www.googleapis.com/auth/cloud-platform',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/webmasters',
      'https://www.googleapis.com/auth/siteverification',
      'https://www.googleapis.com/auth/analytics.edit',
      'https://www.googleapis.com/auth/adsense.readonly',
    ];
    for (const scope of required) {
      assert.ok(GOOGLE_SCOPES.includes(scope), `missing ${scope}`);
    }
    assert.strictEqual(new Set(GOOGLE_SCOPES).size, GOOGLE_SCOPES.length);
  });

  test('google-auth: every service shares ONE token store path', () => {
    assert.strictEqual(googleTokenStorePath('/brand'), path.join('/brand', '.omega', 'auth', 'google-tokens.json'));
  });

  test('google-auth: cached token with the full scope grant serves without any flow', async () => {
    const storePath = tmpStore({
      access_token: 'cached-token',
      refresh_token: 'r',
      expiry: Date.now() + 3_600_000,
      scopes: [...GOOGLE_SCOPES],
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
      assert.ok(error.message.startsWith(`Google consent required (scopes: ${GOOGLE_SCOPES.join(', ')})`), error.message);
      assert.match(error.message, /run the service once interactively/);
      return true;
    });
  });

  test('google-auth: the client\'s own env says headless, so no consent opens though stdout is a terminal', async (t) => {
    // Only the process has a stdout, and `t.mock.property` refuses a property a piped one lacks
    const { isTTY } = process.stdout;
    process.stdout.isTTY = true;
    t.after(() => { process.stdout.isTTY = isTTY; });
    // A flow that did open ends on its own callback, never in a browser
    t.mock.method(opener, 'openExternal', async (url) => {
      fetch(`${new URL(url).searchParams.get('redirect_uri')}?error=a_consent_flow_opened`).catch(() => {});
      return true;
    });

    await assert.rejects(headlessClient(tmpStore(null)).getAccessToken(), { code: CONSENT_REQUIRED });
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

  test('google-auth: saveTokens records the granted scopes', () => {
    const storePath = tmpStore(null);
    const auth = client(storePath);

    auth.saveTokens({ access_token: 'a', refresh_token: 'r', expiry: 123 });

    const written = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    assert.deepStrictEqual(written.scopes, GOOGLE_SCOPES);
    assert.strictEqual(written.access_token, 'a');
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

  test('google-auth: 403s name the acting identity, grant command, and re-consent path', async (t) => {
    const storePath = cachedStore({ account_email: 'itw.creative.works@gmail.com' });
    stubFetch(t, {
      ok: false,
      status: 403,
      body: { error: { message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } },
    });
    await assert.rejects(client(storePath).makeRequest('https://cloudbilling.googleapis.com/v1/projects/omegajs/billingInfo'), (err) => {
        assert.match(err.message, /The caller does not have permission/, 'keeps the raw API message');
        assert.match(err.message, /acting Google identity: itw\.creative\.works@gmail\.com/, 'names the acting account');
        assert.ok(err.message.includes(storePath), 'names the token store');
        assert.ok(err.message.includes('gcloud projects add-iam-policy-binding omegajs --member=user:itw.creative.works@gmail.com --role=roles/owner'), 'gives the exact grant command with the project parsed from the URL');
        assert.match(err.message, /consent as an owning account/, 'offers the re-consent alternative');
        assert.strictEqual(err.status, 'PERMISSION_DENIED');
        return true;
      });
  });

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

  test('google-auth: saveTokens merges over the store — refresh saves keep account_email', () => {
    const storePath = cachedStore({ account_email: 'itw.creative.works@gmail.com' });

    client(storePath).saveTokens({ access_token: 'new-token', refresh_token: 'r', expiry: 456 });

    const written = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    assert.strictEqual(written.access_token, 'new-token', 'new token written');
    assert.strictEqual(written.account_email, 'itw.creative.works@gmail.com', 'sidecar identity survives the refresh save');
  });
});
