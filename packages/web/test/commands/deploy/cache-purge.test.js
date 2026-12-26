/**
 * Cloudflare cache purge: direct API with the brand's own token, zone from
 * config `edge.providers.cloudflare.zone` or looked up by the brand URL's
 * apex, clean skips without a token, dry-run plans without purging. All over
 * an injected fetch recorder, and `omega purge` itself over one that only notes
 * who it was asked for: no live Cloudflare in the suite.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, run, verbEnv } = require('@omega.js/web/test');
const { purgeZoneCache } = require('../../../dist/purge.js');
const { webTarget, CLI_RUN } = require('../../lib/web-target.js');

// Loaded ahead of the verb: each address it asks goes in the file `asked` beside this one, and gets no answer
const NOTES_ASKED = `globalThis.fetch = async (url) => {
  require('node:fs').appendFileSync(require('node:path').join(__dirname, 'asked'), String(url));
  throw new Error('no network here');
};
`;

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
      'config/omega.json5': `{
        brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
        edge: { providers: { cloudflare: { zone: 'zone-123' } } },
        targets: { web: { type: 'web' } },
      }`,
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

  test('purge: a Cloudflare error surfaces with the API detail', async () => {
    const { fetcher } = recorder([{ success: false, errors: [{ code: 9109, message: 'Invalid access token' }] }]);
    await assert.rejects(purgeZoneCache({ config: { edge: { providers: { cloudflare: { zone: 'z' } } } }, token: 'bad', fetcher }), { message: /Invalid access token/ });
  });

  test('purge: the DNS-scoped-token failure (code 10000) names the missing Cache Purge permission', async () => {
    const { fetcher } = recorder([{ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }]);
    await assert.rejects(purgeZoneCache({ config: { edge: { providers: { cloudflare: { zone: 'z' } } } }, token: 'dns-only', fetcher }), { message: /Cache Purge permission.*dash\.cloudflare\.com/ });
  });
});
