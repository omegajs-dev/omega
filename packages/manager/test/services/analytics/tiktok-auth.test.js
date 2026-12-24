/**
 * TikTok pixel authorization — the setup mints the Events API token
 * instead of demanding a standing .env key: the app secret is asked for ONCE
 * (never persisted), the portal authorization is walked with the Enter-gated
 * open, the pasted auth_code is exchanged inline, and ONLY the long-lived
 * TIKTOK_ACCESS_TOKEN lands in the brand .env.
 *
 * TikTok is NEVER called for real here — the exchange rides an injected seam,
 * and the one shape test drives a fake fetch.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');

const opener = require('@omega.js/devkit/open');

const { acquireTikTokToken } = require('../../../src/services/analytics/lib/tiktok-auth.js');
const { exchangeAuthCode, TIKTOK_APP_URL, isAuthUrlFor, parseAuthCode } = require('../../../src/services/analytics/lib/tiktok-api.js');
const { TIKTOK_PIXEL } = require('../../../src/services/analytics/lib/pixel-specs.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../lib/interactive.js');

const CONFIG_SOURCE = '{\n  brand: { id: "b", name: "Brand" },\n  analytics: { providers: { tiktok: { appId: "7300000000000000000" } } },\n}\n';

/** One run's context, on an env of its own that holds no token. */
function makeContext(overrides = {}) {
  const brandRoot = overrides.brandRoot || makeBrandRoot(CONFIG_SOURCE);
  return {
    brandId: 'b',
    brandRoot,
    brandConfig: {
      brand: { id: 'b', name: 'Brand' },
      analytics: { providers: { tiktok: { appId: '7300000000000000000' } } },
    },
    options: { env: ownEnv(['TIKTOK_ACCESS_TOKEN']) },
    ...overrides,
  };
}

describe('tiktok-auth', () => {
  test('tiktok-auth: a token already in the environment is converged — nothing is asked or called', async () => {
    const context = makeContext({
      options: { env: ownEnv({ TIKTOK_ACCESS_TOKEN: 'already-there' }) },
      tiktokExchange: () => { throw new Error('must not exchange'); },
    });
    assert.strictEqual(await acquireTikTokToken(context, TIKTOK_PIXEL), true);
  });

  test('tiktok-auth: a headless run never prompts — it steps aside for the guidance', async () => {
    const context = makeContext({ tiktokExchange: () => { throw new Error('must not exchange'); } });
    assert.strictEqual(await acquireTikTokToken(context, TIKTOK_PIXEL), false);
    assert.strictEqual(context.options.env.TIKTOK_ACCESS_TOKEN, undefined);
  });

  test('tiktok-auth: the one-pass authorization pastes the secret, walks the portal, and persists ONLY the token', async () => {
    const opened = [];
    const exchanged = [];
    const context = makeContext({
      tiktokExchange: async (params) => { exchanged.push(params); return 'long-lived-token'; },
    });

    const tty = openTtyPrompt();
    try {
      const run = acquireTikTokToken(context, TIKTOK_PIXEL, {
        gate: false,
        prompt: { pressEnterToOpen: async (url, label) => { opened.push([url, label]); return true; } },
      });
      await tty.answer('TikTok app secret', 'app-secret-value\r');
      await tty.answer('Advertiser authorization URL', 'https://business-api.tiktok.com/portal/auth?app_id=7300000000000000000&state=your_custom_params&redirect_uri=https%3A%2F%2Fitwcreativeworks.com\r');
      await tty.answer('redirect URL', 'AUTHCODE123\r');
      const ok = await run;

      assert.strictEqual(ok, true);
      // Exchanged inline, with the app id from config
      assert.deepStrictEqual(exchanged, [{ appId: '7300000000000000000', secret: 'app-secret-value', authCode: 'AUTHCODE123' }]);
      // The app page was OFFERED (never auto-opened), then the PASTED authorization URL
      assert.strictEqual(opened.length, 2);
      assert.strictEqual(opened[0][0], 'https://business-api.tiktok.com/portal/apps/7300000000000000000');
      assert.strictEqual(opened[1][0], 'https://business-api.tiktok.com/portal/auth?app_id=7300000000000000000&state=your_custom_params&redirect_uri=https%3A%2F%2Fitwcreativeworks.com');

      // ONLY the long-lived token is persisted — the secret was mint-time only
      const env = fs.readFileSync(path.join(context.brandRoot, '.env'), 'utf8');
      assert.match(env, /TIKTOK_ACCESS_TOKEN="long-lived-token"/);
      assert.doesNotMatch(env, /app-secret-value/);
      assert.doesNotMatch(env, /TIKTOK_APP_SECRET/);
      assert.doesNotMatch(env, /AUTHCODE123/);
      assert.strictEqual(context.options.env.TIKTOK_ACCESS_TOKEN, 'long-lived-token');
    } finally {
      tty.close();
    }
  });

  test('tiktok-auth: an empty secret or auth code ends the pass with nothing written', async () => {
    const context = makeContext({ tiktokExchange: () => { throw new Error('must not exchange'); } });

    const tty = openTtyPrompt();
    try {
      const run = acquireTikTokToken(context, TIKTOK_PIXEL, {
        gate: false,
        prompt: { pressEnterToOpen: async () => true },
      });
      await tty.answer('TikTok app secret', '\r');
      const ok = await run;

      assert.strictEqual(ok, false);
      assert.strictEqual(context.options.env.TIKTOK_ACCESS_TOKEN, undefined);
      assert.strictEqual(fs.existsSync(path.join(context.brandRoot, '.env')), false);
    } finally {
      tty.close();
    }
  });

  test('tiktok-auth: a failed exchange warns and writes nothing: the walk continues', async (t) => {
    const context = makeContext({
      tiktokExchange: async () => { throw new Error('TikTok API error (40002): invalid auth_code'); },
    });

    const tty = openTtyPrompt();
    const lines = captureConsole(t);
    try {
      const run = acquireTikTokToken(context, TIKTOK_PIXEL, {
        gate: false,
        prompt: { pressEnterToOpen: async () => true },
      });
      await tty.answer('TikTok app secret', 'secret\r');
      await tty.answer('Advertiser authorization URL', 'https://business-api.tiktok.com/portal/auth?app_id=7300000000000000000&state=your_custom_params&redirect_uri=https%3A%2F%2Fitwcreativeworks.com\r');
      await tty.answer('redirect URL', 'BAD\r');
      const ok = await run;

      assert.strictEqual(ok, false);
      assert.strictEqual(context.options.env.TIKTOK_ACCESS_TOKEN, undefined);
      assert.strictEqual(fs.existsSync(path.join(context.brandRoot, '.env')), false);
      assert.match(lines.join('\n'), /invalid auth_code/);
    } finally {
      tty.close();
    }
  });

  test('tiktok-auth: no app id + headless → the pass ends, nothing asked and nothing landed', async () => {
    const context = makeContext({
      brandRoot: makeBrandRoot('{\n  brand: { id: "b" },\n  analytics: { providers: { tiktok: {} } },\n}\n'),
      tiktokExchange: () => { throw new Error('must not exchange'); },
    });
    context.brandConfig.analytics.providers.tiktok = {};

    const ok = await acquireTikTokToken(context, TIKTOK_PIXEL, {
      gate: false,
      // The secret must never be asked for without an app id to exchange with
      prompt: { password: () => { throw new Error('must not ask for the secret'); } },
    });

    assert.strictEqual(ok, false);
    // Nothing landed in config either — a headless run never prompts
    assert.doesNotMatch(readConfigSource(context.brandRoot), /appId/);
  });

  test('tiktok-auth: a missing app id is ASKED for, lands in omega.json5, and the SAME pass mints the token', async (t) => {
    const opened = [];
    const exchanged = [];
    const context = makeContext({
      brandRoot: makeBrandRoot('{\n  brand: { id: "b" },\n  analytics: { providers: { tiktok: {} } }, // the app id lands here\n}\n'),
      tiktokExchange: async (params) => { exchanged.push(params); return 'minted-token'; },
    });
    context.brandConfig.analytics.providers.tiktok = {};

    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();
    try {
      const run = acquireTikTokToken(context, TIKTOK_PIXEL, {
        gate: false,
        prompt: { pressEnterToOpen: async () => true },
      });
      await tty.answer('TikTok developer app id', '7399999999999999999\r');
      await tty.answer('TikTok app secret', 'app-secret-value\r');
      await tty.answer('Advertiser authorization URL', 'https://business-api.tiktok.com/portal/auth?app_id=7399999999999999999&state=your_custom_params&redirect_uri=https%3A%2F%2Fitwcreativeworks.com\r');
      await tty.answer('redirect URL', 'AUTHCODE123\r');
      const ok = await run;

      assert.strictEqual(ok, true);
      // The developer-portal page is where an app id comes from
      assert.deepStrictEqual(opened, ['https://business-api.tiktok.com/portal/apps']);
      // Landed in config (comment-preserving) and in memory
      assert.match(readConfigSource(context.brandRoot), /appId: "7399999999999999999"/);
      assert.match(readConfigSource(context.brandRoot), /\/\/ the app id lands here/);
      assert.strictEqual(context.brandConfig.analytics.providers.tiktok.appId, '7399999999999999999');
      // ...and the mint continued in the SAME pass, on the id just entered
      assert.deepStrictEqual(exchanged, [{ appId: '7399999999999999999', secret: 'app-secret-value', authCode: 'AUTHCODE123' }]);
      assert.match(fs.readFileSync(path.join(context.brandRoot, '.env'), 'utf8'), /TIKTOK_ACCESS_TOKEN="minted-token"/);
    } finally {
      tty.close();
    }
  });

  test('tiktok-auth: in a brand of a company the app id is saved for the company, and the token it mints stays in the brand', async (t) => {
    const { env, companyRoot } = companyMachine('{}', { base: ownEnv(['TIKTOK_ACCESS_TOKEN']) });
    const source = '{ brand: { id: "b" }, company: { id: "fixture-co" } }\n';
    const context = makeContext({
      brandRoot: makeBrandRoot(source),
      companyRoot,
      brandConfig: { brand: { id: 'b' }, analytics: { providers: { tiktok: {} } } },
      options: { env },
      tiktokExchange: async () => 'minted-token',
    });
    t.mock.method(opener, 'openExternal', async () => true);
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = acquireTikTokToken(context, TIKTOK_PIXEL, { gate: false, prompt: { pressEnterToOpen: async () => true } });
    await tty.answer('TikTok developer app id', '7399999999999999999\r');
    await tty.answer('TikTok app secret', 'app-secret-value\r');
    await tty.answer('Advertiser authorization URL', 'https://business-api.tiktok.com/portal/auth?app_id=7399999999999999999&state=x&redirect_uri=https%3A%2F%2Fexample.com\r');
    await tty.answer('redirect URL', 'AUTHCODE123\r');

    assert.strictEqual(await run, true);
    assert.deepStrictEqual(JSON5.parse(readConfigSource(companyRoot)), { analytics: { providers: { tiktok: { appId: '7399999999999999999' } } } });
    assert.strictEqual(readConfigSource(context.brandRoot), source);
    // A token at the company would make every brand of it a pixel with no question
    assert.match(fs.readFileSync(path.join(context.brandRoot, '.env'), 'utf8'), /^TIKTOK_ACCESS_TOKEN="minted-token"$/m);
    assert.strictEqual(fs.existsSync(path.join(companyRoot, '.env')), false);
  });

  test('tiktok-api: the exchange posts app_id + secret + auth_code and carries NO Access-Token header', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: { access_token: 'tt-long-lived' } }) };
    };

    const token = await exchangeAuthCode({ appId: '73', secret: 's', authCode: 'c' }, fetchImpl);

    assert.strictEqual(token, 'tt-long-lived');
    assert.strictEqual(calls[0].url, 'https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/');
    assert.deepStrictEqual(JSON.parse(calls[0].init.body), { app_id: '73', secret: 's', auth_code: 'c' });
    assert.strictEqual(calls[0].init.headers['Access-Token'], undefined);
  });

  test('tiktok-api: a non-zero code on the exchange is an error, never a silent empty token', async () => {
    const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ code: 40002, message: 'invalid auth_code' }) });

    await assert.rejects((() => exchangeAuthCode({ appId: '73', secret: 's', authCode: 'bad' }, fetchImpl))(), { message: /invalid auth_code/ });
  });

  test('tiktok-api: the setup opens the APP PAGE and takes the app\'s own authorization URL — never a built one', () => {
    assert.strictEqual(TIKTOK_APP_URL('7676623375900344340'), 'https://business-api.tiktok.com/portal/apps/7676623375900344340');
    const auth = 'https://business-api.tiktok.com/portal/auth?app_id=7676623375900344340&state=your_custom_params&redirect_uri=https%3A%2F%2Fitwcreativeworks.com';
    assert.strictEqual(isAuthUrlFor(auth, '7676623375900344340'), true);
    assert.strictEqual(isAuthUrlFor(auth, '1'), false);
    assert.strictEqual(isAuthUrlFor('https://business-api.tiktok.com/portal/apps/7676623375900344340', '7676623375900344340'), false);
    assert.strictEqual(isAuthUrlFor('not a url', '7676623375900344340'), false);
  });

  test('tiktok-api: the auth_code is read out of the pasted redirect URL, or taken bare', () => {
    assert.strictEqual(parseAuthCode('https://itwcreativeworks.com/?auth_code=ABC123&code=ABC123&state=your_custom_params'), 'ABC123');
    assert.strictEqual(parseAuthCode('ABC123'), 'ABC123');
    assert.strictEqual(parseAuthCode('https://itwcreativeworks.com/?state=x'), '');
    assert.strictEqual(parseAuthCode(''), '');
  });
});
