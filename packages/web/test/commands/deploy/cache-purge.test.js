/**
 * Cloudflare cache purge: direct API with the brand's own token, zone from
 * config `edge.providers.cloudflare.zone` or looked up by the brand URL's
 * apex, clean skips without a token, dry-run plans without purging. All over
 * an injected fetch recorder, and `omega purge` itself over one that only notes
 * who it was asked for. A refusal goes through the real request helper, whose own
 * fetch is answered here: no live Cloudflare in the suite.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, run, verbEnv, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { purgeZoneCache } = require('../../../dist/purge.js');
const { directDeploy } = require('../../lib/direct-deploy.js');
const { webTarget, CLI_RUN } = require('../../lib/web-target.js');

// Loaded ahead of the verb: each address it asks goes in the file `asked` beside this one, and gets no answer
const NOTES_ASKED = `globalThis.fetch = async (url) => {
  require('node:fs').appendFileSync(require('node:path').join(__dirname, 'asked'), String(url));
  throw new Error('no network here');
};
`;

// Loaded ahead of the verb: Cloudflare refuses to clear the cache, and GitHub's API holds nothing yet
const REFUSES_PURGE = `globalThis.fetch = async (url) => (String(url).includes('/purge_cache')
  ? Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: 403 })
  : Response.json({ message: 'Not Found' }, { status: 404 }));
`;

// The fixture brand with its zone named, so a purge asks for no other address
const ZONED_CONFIG = `{
  brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
  repo: { provider: 'github', owner: 'Fixture-Org' },
  edge: { providers: { cloudflare: { zone: 'zone-123' } } },
  targets: { web: { type: 'web' } },
}`;
const ZONE_123 = { edge: { providers: { cloudflare: { zone: 'zone-123' } } } };

const MISSING_PURGE = 'CLOUDFLARE_TOKEN is missing the permission "Zone > Cache Purge > Purge": without it omega cannot clear the cache after a deploy. Add it at ';

/** Cloudflare refuses the case's purge with <error> under a 403, through the real request helper. */
function refusePurge(t, error) {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ success: false, errors: [error] }, { status: 403 }));
}

/** Recording fetcher: scripted responses in call order. */
function recorder(responses) {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options });
    return responses[calls.length - 1];
  };
  return { calls, fetcher };
}

describe('purge', () => {
  test('purge: explicit edge.providers.cloudflare.zone purges directly: one POST, bearer token, purge_everything', async () => {
    const { calls, fetcher } = recorder([{ success: true }]);
    const result = await purgeZoneCache({
      config: { edge: { providers: { cloudflare: { zone: 'zone-123' } } }, brand: { url: 'https://x.dev' } },
      token: 'tok-1',
      fetcher,
    });

    assert.deepStrictEqual(result, { status: 'purged', zone: 'zone-123', zoneName: null });
    assert.strictEqual(calls.length, 1, 'no lookup when the zone is configured');
    assert.strictEqual(calls[0].url, 'https://api.cloudflare.com/client/v4/zones/zone-123/purge_cache');
    assert.strictEqual(calls[0].options.headers.Authorization, 'Bearer tok-1');
    assert.deepStrictEqual(calls[0].options.body, { purge_everything: true });
  });

  // A deploy hands over its config and its env alone, so the key's name is read here
  test('purge: with no token handed in, the one the deploy\'s env holds as CLOUDFLARE_TOKEN clears the cache', async () => {
    const { calls, fetcher } = recorder([{ success: true }]);
    const result = await purgeZoneCache({
      config: { edge: { providers: { cloudflare: { zone: 'zone-123' } } } },
      env: { CLOUDFLARE_TOKEN: 'tok-env' },
      fetcher,
    });

    assert.strictEqual(result.status, 'purged', result.reason);
    assert.deepStrictEqual(calls.map(({ options }) => options.headers.Authorization), ['Bearer tok-env']);
  });

  test('purge: no configured zone → looked up by the brand apex, then purged', async () => {
    const { calls, fetcher } = recorder([
      { result: [{ id: 'zone-abc', name: 'omegajs.dev' }] },
      { success: true },
    ]);
    const result = await purgeZoneCache({
      config: { brand: { url: 'https://playground.omegajs.dev' } },
      token: 'tok-2',
      fetcher,
    });

    assert.deepStrictEqual(result, { status: 'purged', zone: 'zone-abc', zoneName: 'omegajs.dev' });
    assert.strictEqual(calls[0].url, 'https://api.cloudflare.com/client/v4/zones?name=omegajs.dev');
    assert.strictEqual(calls[1].url, 'https://api.cloudflare.com/client/v4/zones/zone-abc/purge_cache');
  });

  test('purge: a brand on a suffix of two labels purges its own zone, never one named by the suffix', async () => {
    const { calls, fetcher } = recorder([
      { result: [{ id: 'zone-uk', name: 'example.co.uk' }] },
      { success: true },
    ]);
    const result = await purgeZoneCache({
      config: { brand: { url: 'https://www.example.co.uk' } },
      token: 'tok-3',
      fetcher,
    });

    assert.deepStrictEqual(calls.map(({ url }) => url), [
      'https://api.cloudflare.com/client/v4/zones?name=example.co.uk',
      'https://api.cloudflare.com/client/v4/zones/zone-uk/purge_cache',
    ]);
    assert.deepStrictEqual(result, { status: 'purged', zone: 'zone-uk', zoneName: 'example.co.uk' });
  });

  test('purge: skips cleanly: no token, invisible zone, no brand.url; zero writes', async () => {
    const none = await purgeZoneCache({ config: { brand: { url: 'https://x.dev' } }, token: '', fetcher: () => { throw new Error('must not fetch'); } });
    assert.strictEqual(none.status, 'skipped');
    assert.match(none.reason, /CLOUDFLARE_TOKEN/);

    const { calls, fetcher } = recorder([{ result: [] }]);
    const invisible = await purgeZoneCache({ config: { brand: { url: 'https://ghost.example.com' } }, token: 't', fetcher });
    assert.strictEqual(invisible.status, 'skipped');
    assert.match(invisible.reason, /no Cloudflare zone named example.com/);
    assert.strictEqual(calls.length, 1, 'lookup only, never a purge');

    const noUrl = await purgeZoneCache({ config: { brand: {} }, token: 't', fetcher: () => { throw new Error('must not fetch'); } });
    assert.strictEqual(noUrl.status, 'skipped');
    assert.match(noUrl.reason, /no brand\.url to derive the zone from/);
  });

  test('purge: a default Pages brand.url with no zone id skips with the one reason and sends no request', async () => {
    const { calls, fetcher } = recorder([]);
    const result = await purgeZoneCache({ config: { brand: { url: 'https://dreamr-design.github.io/dreamr-web' } }, token: 't', fetcher });

    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage');
    assert.deepStrictEqual(calls, []);
  });

  test('purge: dry run resolves the zone and plans, sends no purge', async () => {
    const { calls, fetcher } = recorder([{ result: [{ id: 'zone-dry', name: 'omegajs.dev' }] }]);
    const result = await purgeZoneCache({
      config: { brand: { url: 'https://playground.omegajs.dev' } },
      token: 't',
      dryRun: true,
      fetcher,
    });

    assert.deepStrictEqual(result, { status: 'planned', zone: 'zone-dry', zoneName: 'omegajs.dev' });
    assert.strictEqual(calls.length, 1, 'lookup only');
  });

  test('purge: `omega purge --dry-run` of a brand that names its zone prints the one plan line and asks nobody', () => {
    const dir = webTarget({
      'config/omega.json5': ZONED_CONFIG,
      'fetch.js': NOTES_ASKED,
    }, 'omega-purge-dry-');
    const env = verbEnv({ OMEGA_SKIP_FRESHNESS: '1', NO_COLOR: '1', CLOUDFLARE_TOKEN: 'made-up' });

    const { status, output } = run(process.execPath, ['--require', path.join(dir, 'fetch.js'), CLI_RUN, 'purge', '--dry-run'], { cwd: dir, env });

    assert.strictEqual(status, 0, output);
    const plans = output.split('\n').filter((line) => line.includes('Dry run'));
    assert.strictEqual(plans.length, 1, output);
    assert.ok(plans[0].endsWith('⊘ Dry run: would purge Cloudflare zone zone-123 (purge_everything)'), output);
    assert.strictEqual(fs.existsSync(path.join(dir, 'asked')), false, 'it asked an address');
  });

  test('purge: a token Cloudflare does not take surfaces with Cloudflare\'s own words, never as a missing permission', async (t) => {
    refusePurge(t, { code: 9109, message: 'Invalid access token' });

    await assert.rejects(purgeZoneCache({ config: ZONE_123, token: 'bad' }), ({ message }) => {
      assert.match(message, /Invalid access token/);
      assert.doesNotMatch(message, /is missing the permission/);
      return true;
    });
  });

  test('purge: a token that may not clear the cache fails with the line for Cache Purge, and the page of an account\'s token', async (t) => {
    refusePurge(t, { code: 10000, message: 'Authentication error' });

    await assert.rejects(purgeZoneCache({ config: ZONE_123, env: { CLOUDFLARE_TOKEN: 'cfat_made-up' } }), ({ message }) => {
      assert.ok(message.includes(`${MISSING_PURGE}https://dash.cloudflare.com/?to=/:account/settings/api-tokens (Cloudflare said: `), message);
      assert.match(message, /Authentication error/);
      return true;
    });
  });

  test('purge: `omega purge` a token may not do ends on the line for Cache Purge, and fails', () => {
    const dir = webTarget({ 'config/omega.json5': ZONED_CONFIG, 'fetch.js': REFUSES_PURGE }, 'omega-purge-refused-');
    const env = verbEnv({ OMEGA_SKIP_FRESHNESS: '1', NO_COLOR: '1', CLOUDFLARE_TOKEN: 'cfut_made-up' });

    const { status, output } = run(process.execPath, ['--require', path.join(dir, 'fetch.js'), CLI_RUN, 'purge'], { cwd: dir, env });

    assert.strictEqual(status, 1, output);
    assert.ok(output.includes(MISSING_PURGE), output);
  });

  test('purge: a deploy whose token may not clear the cache still succeeds, and prints the line for Cache Purge as its warning', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const { begin, pushed } = directDeploy({ 'index.html': '<h1>built</h1>\n' }, {
      files: { 'config/omega.json5': ZONED_CONFIG, 'github-api.js': REFUSES_PURGE },
      env: { CLOUDFLARE_TOKEN: 'cfut_made-up', NO_COLOR: '1' },
    });
    const deploy = begin();
    t.after(() => deploy.end('SIGKILL'));

    const { status } = await deploy.done;

    assert.strictEqual(status, 0, deploy.output());
    assert.strictEqual(pushed(), 'gh-pages');
    assert.ok(deploy.output().includes(MISSING_PURGE), deploy.output());
  });
});
