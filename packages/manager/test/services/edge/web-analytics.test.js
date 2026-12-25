/**
 * The edge service's `web-analytics` operation: the whole walk over a
 * converged zone, with the account's Web Analytics sites answered by the
 * recording fake, proves the resolved `edge.providers.cloudflare.webAnalytics
 * .enabled` reaches the zone (create, update, no write), that a token which may
 * not read the sites warns without stopping the walk, and that a refused write
 * fails the operation.
 * A source guard holds the edge service to one account id resolver.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { join, relative } = require('node:path');
const jetpack = require('fs-jetpack');

const {
  ZONE, RUM_SITES, brandConfig, fakeApi, runService, convergedResponses, rumSite, rumResponses, forbidden,
} = require('../../lib/edge-fixture.js');

// Tests must never see a real token from the shell environment
applyEnv({ CLOUDFLARE_TOKEN: undefined, SENDGRID_API_KEY: undefined });

const EDGE_DIR = join(__dirname, '..', '..', '..', 'src', 'services', 'edge');
const ANSI = /\x1b\[[0-9;]*m/g;

// A site the account holds for a zone that is not this brand's
const OTHER_ZONE_SITE = { siteTag: 'site-other', zoneTag: 'zone-other', zoneName: 'other.test' };

/** The brand's config with `webAnalytics` as it writes it, the short form `false` included. */
function configWriting(webAnalytics) {
  const config = brandConfig();
  config.edge.providers.cloudflare.webAnalytics = webAnalytics;
  return config;
}

const configWith = (enabled) => configWriting({ enabled });

/** The whole edge walk over a converged zone, the case <t>'s console.log captured, each write put to `refuse`. */
async function walk(t, config, rum, refuse) {
  const api = fakeApi({ zones: [ZONE], responses: { ...convergedResponses(config), ...rumResponses(rum) }, refuse });
  const captured = captureConsole(t);
  const result = await runService(config, api);
  return { api, result, lines: captured.map((line) => line.replace(ANSI, '')) };
}

/** The log lines the walk printed under the `web-analytics` operation. */
function operationLog(lines) {
  const start = lines.findIndex((line) => line.trim() === '→ web-analytics');
  assert.notStrictEqual(start, -1, 'the walk ran the web-analytics operation');
  const end = lines.findIndex((line, i) => i > start && /^\s*→ \S+$/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

const writes = (api) => api.mutations().map((call) => `${call.method} ${call.endpoint}`);
const readSites = (api) => api.call('GET', `${RUM_SITES}/list`);

describe('edge-web-analytics', () => {
  // ─── The reconcile ───────────────────────────────────────────────────────────
  test('web-analytics: no site for the zone and the key true creates one, auto-installed, for the zone tag', async (t) => {
    const { api, result } = await walk(t, configWith(true), {
      sites: [rumSite({ ...OTHER_ZONE_SITE, enabled: true })],
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(writes(api), [`POST ${RUM_SITES}`]);
    const { body } = api.mutations()[0];
    assert.strictEqual(body.zone_tag, ZONE.id);
    assert.strictEqual(body.auto_install, true);
    // Cloudflare's create takes no `enabled`: a new site starts enabled
    assert.notStrictEqual(body.enabled, false);
  });

  test('web-analytics: a site present and disabled with the key true gets one update to enabled', async (t) => {
    const { api, result } = await walk(t, configWith(true), {
      sites: [rumSite({ ...OTHER_ZONE_SITE, enabled: true }), rumSite({ siteTag: 'site-1', enabled: false })],
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(writes(api), [`PUT ${RUM_SITES}/site-1`]);
    assert.strictEqual(api.mutations()[0].body.enabled, true);
  });

  test('web-analytics: a site present and enabled gets one update to disabled, the key false or the whole section false', async (t) => {
    for (const written of [{ enabled: false }, false]) {
      const { api, result } = await walk(t, configWriting(written), {
        sites: [rumSite({ ...OTHER_ZONE_SITE, enabled: false }), rumSite({ siteTag: 'site-1', enabled: true })],
      });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(writes(api), [`PUT ${RUM_SITES}/site-1`], `webAnalytics: ${JSON.stringify(written)}`);
      assert.strictEqual(api.mutations()[0].body.enabled, false);
    }
  });

  test('web-analytics: no site for the zone and the key false writes nothing', async (t) => {
    const { api, result } = await walk(t, configWith(false), {
      sites: [rumSite({ ...OTHER_ZONE_SITE, enabled: true })],
    });

    assert.strictEqual(result.status, 'success');
    assert.ok(readSites(api), "the operation read the account's sites");
    assert.deepStrictEqual(writes(api), []);
  });

  test('web-analytics: a site already matching writes nothing and reports no change', async (t) => {
    const { api, result, lines } = await walk(t, configWith(true), {
      sites: [rumSite({ ...OTHER_ZONE_SITE, enabled: false }), rumSite({ siteTag: 'site-1', enabled: true })],
    });

    assert.strictEqual(result.status, 'success');
    assert.ok(readSites(api), "the operation read the account's sites");
    assert.deepStrictEqual(writes(api), []);
    assert.match(operationLog(lines), /No changes needed/);
  });

  test('web-analytics: a 403 warns naming Account Settings Write and every other operation still runs', async (t) => {
    const config = configWith(true);
    const isRum = (call) => call.endpoint.startsWith(RUM_SITES);
    const otherCalls = (api) => api.calls.filter((call) => !isRum(call)).map((call) => `${call.method} ${call.endpoint}`);

    const baseline = await walk(t, config, { sites: [rumSite({ siteTag: 'site-1', enabled: true })] });
    const { api, result } = await walk(t, config, { sites: [], forbidden: true });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined, 'the 403 is a warning, never a failed operation');
    assert.deepStrictEqual(result.warned.map((entry) => entry.operation), ['web-analytics']);
    assert.match(result.warned[0].reason, /Account Settings Write/);
    assert.ok(api.calls.some(isRum), 'the operation reached the Web Analytics endpoint');
    assert.deepStrictEqual(otherCalls(api), otherCalls(baseline.api), 'the walk made every call it makes when the token is allowed');
  });

  test('web-analytics: the zone\'s site on the list\'s second page is found, so it is updated and never created', async (t) => {
    const { api, result } = await walk(t, configWith(true), {
      pages: [[rumSite({ ...OTHER_ZONE_SITE, enabled: true })], [rumSite({ siteTag: 'site-1', enabled: false })]],
    });

    assert.strictEqual(result.status, 'success');
    assert.ok(api.call('GET', `${RUM_SITES}/list?page=2`), 'the operation read the second page');
    assert.deepStrictEqual(writes(api), [`PUT ${RUM_SITES}/site-1`]);
    assert.strictEqual(api.mutations()[0].body.enabled, true);
  });

  test('web-analytics: a 403 known only by its HTTP status warns naming Account Settings Write', async (t) => {
    const { api, result } = await walk(t, configWith(true), { sites: [], forbidden: 'status' });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined, 'the 403 is a warning, never a failed operation');
    assert.deepStrictEqual(result.warned.map((entry) => entry.operation), ['web-analytics']);
    assert.match(result.warned[0].reason, /Account Settings Write/);
    assert.ok(api.calls.some((call) => call.endpoint.startsWith(RUM_SITES)), 'the operation reached the Web Analytics endpoint');
  });

  test('web-analytics: a 500 on the update fails the operation instead of passing for converged', async (t) => {
    const { api, result } = await walk(t, configWith(true), {
      sites: [rumSite({ siteTag: 'site-1', enabled: false })],
      writeError: true,
    });

    assert.ok(api.call('PUT', `${RUM_SITES}/site-1`), 'the update was attempted');
    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(result.failed.map((entry) => entry.operation), ['web-analytics']);
    assert.strictEqual(result.warned, undefined, 'a server error is never downgraded to a warning');
  });

  test('web-analytics: a token that may read the sites and not write one fails the operation with Cloudflare\'s reason, and the later step runs', async (t) => {
    const { api, result } = await walk(t, configWith(true), { sites: [] }, forbidden);

    assert.deepStrictEqual(writes(api), [`POST ${RUM_SITES}`], 'the create was attempted');
    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(result.failed.map((entry) => entry.operation), ['web-analytics']);
    assert.match(result.failed[0].reason, /Authentication error/);
    assert.strictEqual(result.warned, undefined);
    assert.ok(api.call('GET', '/zones/zone-1/workers/routes'), 'the workers step ran');
  });

  // ─── One account id resolver ─────────────────────────────────────────────────
  test('edge source: exactly one function resolves the account id, and every caller uses it', () => {
    const sources = Object.fromEntries(
      jetpack.find(EDGE_DIR, { matching: '**/*.js' })
        .map((file) => [relative(EDGE_DIR, file), jetpack.read(file)]),
    );
    const filesMatching = (pattern) => Object.keys(sources).filter((file) => pattern.test(sources[file])).sort();

    const definers = filesMatching(/\b(?:async\s+)?function\s+accountId\s*\(|\b(?:const|let)\s+accountId\s*=\s*(?:async\b|function\b)/);
    assert.strictEqual(definers.length, 1, `one accountId definition, found in: ${definers.join(', ') || 'none'}`);

    // The former private copies: a getAccountId per handler, zone.js's inline /accounts read
    assert.deepStrictEqual(filesMatching(/\bgetAccountId\b/), [], 'no handler keeps its own getAccountId');
    const lookups = filesMatching(/\.account\.id\b|makeRequest\(\s*['"`]\/accounts['"`]/);
    assert.deepStrictEqual(lookups, definers, 'only the helper reads the account id from the API');

    // A caller may bind the helper under another name (`{ accountId: resolve }`)
    for (const caller of ['ensure/zone.js', 'ensure/email-routing.js', 'ensure/workers.js', 'ensure/web-analytics.js']) {
      const source = sources[caller];
      assert.ok(source, `${caller} exists`);
      const imported = source.match(/\{[^}]*\baccountId\b(?:\s*:\s*(\w+))?[^}]*\}\s*=\s*require\(/);
      assert.ok(imported, `${caller} imports the shared accountId`);
      const binding = imported[1] || 'accountId';
      assert.ok(new RegExp(`\\b${binding}\\(`).test(source), `${caller} calls accountId (as ${binding})`);
    }
  });
});
