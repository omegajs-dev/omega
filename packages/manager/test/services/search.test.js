/**
 * Search service tests — the Search Console domain property + DNS verification +
 * sitemaps against recording fakes for both APIs. Proves skip semantics,
 * the converged zero-mutation no-op, the one-pass verify flow (TXT via
 * Cloudflare, then the wait for Google to see it, with an end), another
 * account's verification record left standing, the no-API ga-link warn, missing-only sitemap
 * submission, what a refused write does, and the dry-run guarantee.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, mkTmp, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const jetpack = require('fs-jetpack');
const { googleScopes } = require('@omega.js/config');

const { OPERATIONS, DEFAULTS } = require('../../src/config.js');
const service = require('../../src/services/search/index.js');
const { operationsOf, ended, assertRefusedAlone, unsaid } = require('../lib/changes.js');
const { denied, googleError, atThirdLook, throughWaits } = require('../lib/cloud-fixture.js');
const { makeBrandRoot, readConfigSource } = require('../lib/config-fixture.js');
const { forbidden, pageOf } = require('../lib/edge-fixture.js');
const { openTtyPrompt } = require('../lib/interactive.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined });

const DOMAIN = 'fixture-brand.test';
const PROPERTY_URL = `sc-domain:${DOMAIN}`;
const GA_PROPERTY = '123456';
const TOKEN = 'google-site-verification=fixtureTokenValue123';
const SITEMAP_URL = `https://${DOMAIN}/sitemap.xml`;

// ─── Fixtures ────────────────────────────────────────────────────────────────

// `gaLinked` = the brand has already confirmed the Search Console ↔ GA
// association. It has no read API on either side, so config is its home.
function brandConfig({ url = `https://${DOMAIN}`, targets = { web: { type: 'web' } }, gaProperty = GA_PROPERTY, gaLinked = false } = {}) {
  const config = {
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url },
    search: { providers: { searchConsole: { ...structuredClone(DEFAULTS.search.providers.searchConsole), ...(gaLinked ? { gaLinked: true } : {}) } } },
    analytics: structuredClone(DEFAULTS.analytics),
    targets,
  };
  config.analytics.providers.google.propertyId = gaProperty;
  return config;
}

// The ga-link confirm writes into omega.json5, so every run gets a real one
const FIXTURE_CONFIG = `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://${DOMAIN}' },
}
`;

// The token is a read: Google answers the same one until it is used
const GSC_READS = ['listSites', 'listSitemaps', 'getVerificationToken'];
const GSC_MUTATIONS = ['addSite', 'submitSitemap', 'verifySite'];

// Google's bad request while the TXT record has not spread, and its bad request for a domain this account proved before
function notSpreadYet() {
  throw googleError('The necessary verification token could not be found on your site.', 400);
}
function verifiedBefore() {
  throw googleError('Site has already been verified by this user.', 400);
}

/** Leave Google's sign-in under a root, the brand's or its company's, as a person's consent does. */
const signIn = (root, token) => jetpack.write(path.join(root, '.omega', 'auth', 'google-tokens.json'), {
  access_token: token, refresh_token: 'r', expiry: Date.now() + 3_600_000, scopes: googleScopes(),
});

// A run on the service's own client, which reads that sign-in and opens no browser
const SIGNED_IN = { GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', OMEGA_NON_INTERACTIVE: '1' };

/** Recording fake GoogleSearchConsoleAPI (method-level, like the others). */
function fakeGsc(responses = {}) {
  const api = { calls: [] };

  for (const method of [...GSC_READS, ...GSC_MUTATIONS]) {
    api[method] = async (...args) => {
      api.calls.push({ method, args });
      if (!(method in responses)) {
        throw new Error(`fakeGsc: no response configured for ${method}(${JSON.stringify(args)})`);
      }
      const value = responses[method];
      return typeof value === 'function' ? await value(...args) : structuredClone(value);
    };
  }

  api.mutations = () => api.calls.filter((c) => GSC_MUTATIONS.includes(c.method));
  api.callsTo = (method) => api.calls.filter((c) => c.method === method);
  return api;
}

/** Recording fake CloudflareAPI: zone lookup + raw dns_records requests, the list in pages. `refuse` is asked about each write, and refuses it by throwing. */
function fakeCf({ zone = { id: 'zone-1', name: DOMAIN, status: 'active' }, txtRecords = [], refuse = () => {} } = {}) {
  const api = { calls: [] };

  api.getZoneByName = async (name) => {
    api.calls.push({ method: 'getZoneByName', name });
    return zone;
  };

  api.makeRequest = async (endpoint, options = {}) => {
    const method = options.method || 'GET';
    api.calls.push({ method: 'makeRequest', httpMethod: method, endpoint, body: options.body ? JSON.parse(options.body) : null });
    if (method === 'GET') {
      const { result, resultInfo } = pageOf(txtRecords, endpoint);
      return { result, result_info: resultInfo };
    }
    refuse();
    return { result: {} };
  };

  api.mutations = () => api.calls.filter((c) => c.method === 'makeRequest' && c.httpMethod !== 'GET');
  return api;
}

function runService(config, { gsc, cloudflare = null, options = {}, brandRoot, companyRoot = null } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: brandRoot || makeBrandRoot(FIXTURE_CONFIG), // the ga-link confirm writes here
    companyRoot,
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.search,
    options,
    searchConsoleApi: gsc,
    cloudflareApi: cloudflare,
  });
}

/** What Search Console answers a brand that has no property yet, until every write went through. */
const NO_PROPERTY = { listSites: [], getVerificationToken: { token: TOKEN }, verifySite: {}, addSite: {}, listSitemaps: [{ path: SITEMAP_URL }] };

// How a wait that is over names the one command that does the rest
const FINISH = /finish it with npx omega manage --service=search$/;

/** What may be refused on the way to the property, who says why, and the calls that build on it, which are never sent. */
const REFUSALS = {
  'the TXT record': { refuse: forbidden, reason: /Authentication error/, unsent: ['verifySite', 'addSite', 'listSitemaps'] },
  'the proof of the domain': { answers: { verifySite: denied }, reason: /The caller does not have permission/, unsent: ['addSite', 'listSitemaps'] },
  'the property itself': { answers: { addSite: denied }, reason: /The caller does not have permission/, unsent: ['listSitemaps'] },
};

describe('search', () => {
  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('search: skips without Google credentials', async () => {
    const result = await runService(brandConfig());
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /GOOGLE_CLIENT_ID/);
  });

  test('search: search.providers.searchConsole.enabled = false skips the service', async () => {
    const config = brandConfig();
    config.search.providers.searchConsole.enabled = false;

    const result = await runService(config, { gsc: fakeGsc() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /search\.providers\.searchConsole\.enabled/);
  });

  test('search: skips without brand.url', async () => {
    const result = await runService(brandConfig({ url: '' }), { gsc: fakeGsc() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /brand\.url/);
  });

  test('search: a default Pages brand.url is no domain, so setup skips with the one reason before any property call', async () => {
    const gsc = fakeGsc();
    const result = await runService(brandConfig({ url: 'https://dreamr-design.github.io/dreamr-web' }), { gsc });

    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage');
    assert.deepStrictEqual(gsc.calls, []);
  });

  // ─── Whose sign-in Google is asked with ──────────────────────────────────────
  test('search: Google is asked with the company\'s sign-in when the brand has none, and with the brand\'s own when it has one', async (t) => {
    captureConsole(t);
    const { mock } = t.mock.method(global, 'fetch', async () => Response.json({
      siteEntry: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }],
      sitemap: [{ path: SITEMAP_URL }],
    }));
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    const companyRoot = mkTmp('omega-search-company-');
    const env = ownEnv(SIGNED_IN);

    const askedWith = async () => {
      mock.resetCalls();
      await runService(brandConfig({ gaLinked: true }), { brandRoot, companyRoot, options: { env } });
      return [...new Set(mock.calls.map(({ arguments: [, init] }) => init.headers.Authorization))];
    };

    signIn(companyRoot, 'company-token');
    assert.deepStrictEqual(await askedWith(), ['Bearer company-token']);

    signIn(brandRoot, 'brand-token');
    assert.deepStrictEqual(await askedWith(), ['Bearer brand-token']);
  });

  // ─── Converged no-op ─────────────────────────────────────────────────────────
  test('search: a fully converged brand is a zero-mutation no-op across all 3 operations', async () => {
    const gsc = fakeGsc({
      listSites: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }],
      listSitemaps: [{ path: SITEMAP_URL }],
    });

    const result = await runService(brandConfig({ gaLinked: true }), { gsc });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(gsc.mutations().length, 0);
    assert.strictEqual(result.changes, undefined);
    assert.strictEqual(result.state.propertyUrl, PROPERTY_URL);
  });

  test('search: a brand.url with a path works on the property of the bare domain', async () => {
    const gsc = fakeGsc({
      listSites: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }],
      listSitemaps: [{ path: SITEMAP_URL }],
    });

    await runService(brandConfig({ url: `https://${DOMAIN}/shop`, gaLinked: true }), { gsc });

    assert.deepStrictEqual(gsc.callsTo('listSitemaps').map(({ args }) => args), [[PROPERTY_URL]]);
    assert.deepStrictEqual(gsc.mutations(), [], 'the property and the sitemap that are there are the brand\'s');
  });

  // ─── What Google and Cloudflare refuse ───────────────────────────────────────
  for (const [what, { answers, refuse, reason, unsent }] of Object.entries(REFUSALS)) {
    test(`property: ${what} refused fails the step with its reason, and nothing that builds on it is sent`, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const gsc = fakeGsc({ ...NO_PROPERTY, ...answers });

      const result = await runService(brandConfig({ gaLinked: true }), { gsc, cloudflare: fakeCf({ refuse }) });

      assertRefusedAlone(result, 'property', reason);
      assert.deepStrictEqual(gsc.calls.filter(({ method }) => unsent.includes(method)), []);
    });
  }

  test('sitemaps: a refused sitemap fails the step with Google\'s reason, and the others are submitted', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const config = brandConfig({ gaLinked: true });
    config.search.providers.searchConsole.sitemapPaths = ['/sitemap.xml', '/news.xml'];
    const gsc = fakeGsc({
      listSites: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }],
      listSitemaps: [],
      submitSitemap: (siteUrl, sitemapUrl) => (sitemapUrl === SITEMAP_URL ? denied() : { submitted: true }),
    });

    const result = await runService(config, { gsc });

    assertRefusedAlone(result, 'sitemaps', /The caller does not have permission/);
    assert.deepStrictEqual(ended(result, 'sitemaps'), ['failed', 'made']);
  });

  test('sitemaps: a write Google refuses with an empty answer fails the step, and names the HTTP status', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    t.mock.method(global, 'fetch', async (url, { method } = {}) => (method === 'PUT'
      ? new Response(null, { status: 503, headers: { 'content-length': '0' } })
      : Response.json({ siteEntry: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }], sitemap: [] })));
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);
    signIn(brandRoot, 'brand-token');

    const result = await runService(brandConfig({ gaLinked: true }), { brandRoot, options: { env: ownEnv(SIGNED_IN) } });

    assertRefusedAlone(result, 'sitemaps', /503/);
  });

  // ─── Property creation / verification ────────────────────────────────────────
  test('search: missing property is verified via TXT and added in one pass', async () => {
    const gsc = fakeGsc({
      listSites: [],
      getVerificationToken: { token: TOKEN, method: 'DNS_TXT' },
      verifySite: { site: { identifier: DOMAIN } },
      addSite: { added: true },
      listSitemaps: [{ path: SITEMAP_URL }],
    });
    const cf = fakeCf();

    const result = await runService(brandConfig({ gaLinked: true }), {
      gsc,
      cloudflare: cf,
    });

    assert.strictEqual(result.status, 'success');

    // TXT record posted at the apex with the quoted token
    const posts = cf.mutations().filter((c) => c.httpMethod === 'POST');
    assert.strictEqual(posts.length, 1);
    assert.strictEqual(posts[0].body.type, 'TXT');
    assert.strictEqual(posts[0].body.name, '@');
    assert.strictEqual(posts[0].body.content, `"${TOKEN}"`);

    assert.deepStrictEqual(gsc.callsTo('verifySite')[0].args, [DOMAIN, 'DNS_TXT', 'INET_DOMAIN']);
    assert.deepStrictEqual(gsc.callsTo('addSite')[0].args, [PROPERTY_URL]);
    assert.strictEqual(result.state.propertyUrl, PROPERTY_URL);
  });

  // Another google-site-verification record proves the domain to another
  // Google account, and several may stand side by side
  test('search: another verification record at the domain stays beside the one omega adds', async () => {
    const gsc = fakeGsc({
      listSites: [],
      getVerificationToken: { token: TOKEN },
      verifySite: {},
      addSite: {},
      listSitemaps: [{ path: SITEMAP_URL }],
    });
    const cf = fakeCf({
      txtRecords: [
        { id: 'rec-other', type: 'TXT', name: DOMAIN, content: '"google-site-verification=anotherAccountToken"' },
        { id: 'rec-spf', type: 'TXT', name: DOMAIN, content: 'v=spf1 include:_spf.google.com -all' },
      ],
    });

    await runService(brandConfig({ gaLinked: true }), {
      gsc,
      cloudflare: cf,
    });

    assert.deepStrictEqual(cf.mutations().filter((c) => c.httpMethod === 'DELETE'), []);
    const posts = cf.mutations().filter((c) => c.httpMethod === 'POST');
    assert.deepStrictEqual(posts.map((c) => c.body.content), [`"${TOKEN}"`]);
  });

  test('search: its token is found among more TXT records than one page of them holds, so no second one is written', async () => {
    const notes = Array.from({ length: 120 }, (_, index) => ({ id: `note-${index}`, type: 'TXT', name: `note-${index}.${DOMAIN}`, content: `"note ${index}"` }));
    const cf = fakeCf({ txtRecords: [...notes, { id: 'r1', type: 'TXT', name: DOMAIN, content: `"${TOKEN}"` }] });

    const result = await runService(brandConfig({ gaLinked: true }), { gsc: fakeGsc(NO_PROPERTY), cloudflare: cf });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(cf.mutations(), []);
  });

  test('search: a property Search Console says is there already counts as made, and its sitemaps go on', async () => {
    const gsc = fakeGsc({ ...NO_PROPERTY, addSite: () => { throw googleError('Requested entity already exists', 'ALREADY_EXISTS'); } });

    const result = await runService(brandConfig({ gaLinked: true }), { gsc, cloudflare: fakeCf() });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual([...new Set(ended(result, 'property'))], ['made']);
    assert.strictEqual(result.state.propertyUrl, PROPERTY_URL);
    assert.strictEqual(gsc.callsTo('listSitemaps').length, 1);
  });

  test('search: with no terminal, a record Google sees at the third look proves the domain in the same run', async (t) => {
    const gsc = fakeGsc({ ...NO_PROPERTY, verifySite: atThirdLook(notSpreadYet) });

    const result = await throughWaits(t, () => runService(brandConfig({ gaLinked: true }), { gsc, cloudflare: fakeCf() }));

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(gsc.callsTo('verifySite').length, 3);
    assert.deepStrictEqual(gsc.callsTo('addSite').map(({ args }) => args), [[PROPERTY_URL]]);
  });

  test('search: a record that never spreads ends the wait in a warning with the command that finishes it, and defers the add', async (t) => {
    const gsc = fakeGsc({ ...NO_PROPERTY, verifySite: notSpreadYet });
    const cf = fakeCf();

    const result = await throughWaits(t, () => runService(brandConfig({ gaLinked: true }), { gsc, cloudflare: cf }));

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(operationsOf(result.warned), ['property']);
    assert.deepStrictEqual(ended(result, 'property'), ['made', 'waiting']);
    assert.match(result.changes.at(-1).reason, FINISH);
    assert.ok(gsc.callsTo('verifySite').length > 2, 'Google was asked again and again');
    assert.strictEqual(gsc.callsTo('addSite').length, 0);
    // The record was written, so the command only has to verify and add
    assert.strictEqual(cf.mutations().filter((c) => c.httpMethod === 'POST').length, 1);
    // Downstream operations wait for the property (no listSitemaps either)
    assert.strictEqual(gsc.callsTo('listSitemaps').length, 0);
  });

  test('search: `s` at the wait for the record ends it at once, in the same warning', async (t) => {
    const gsc = fakeGsc({ ...NO_PROPERTY, verifySite: notSpreadYet });
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = runService(brandConfig({ gaLinked: true }), { gsc, cloudflare: fakeCf() });
    await tty.answer('(s)=skip', 's');
    const result = await run;

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(ended(result, 'property'), ['made', 'waiting']);
    assert.match(result.changes.at(-1).reason, FINISH);
  });

  test('search: an already-verified domain still gets the property added', async () => {
    const gsc = fakeGsc({
      listSites: [],
      getVerificationToken: { token: TOKEN },
      verifySite: verifiedBefore,
      addSite: {},
      listSitemaps: [{ path: SITEMAP_URL }],
    });

    const result = await runService(brandConfig({ gaLinked: true }), {
      gsc,
      cloudflare: fakeCf({ txtRecords: [{ id: 'r1', type: 'TXT', name: DOMAIN, content: `"${TOKEN}"` }] }),
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(gsc.callsTo('addSite').length, 1);
  });

  test('search: no Cloudflare token → warned, with the TXT record to add by hand', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const gsc = fakeGsc({
      listSites: [],
      getVerificationToken: { token: TOKEN },
    });

    const result = await runService(brandConfig(), { gsc, cloudflare: null });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.ok(operationsOf(result.warned).includes('property'));
    assert.ok(lines.join('\n').includes(TOKEN), 'the value to paste is on the screen');
    assert.strictEqual(gsc.callsTo('addSite').length, 0);
  });

  test('search: subdomain brands verify at the subdomain label in the apex zone', async () => {
    const gsc = fakeGsc({
      listSites: [],
      getVerificationToken: { token: TOKEN },
      verifySite: {},
      addSite: {},
      listSitemaps: [{ path: `https://app.${DOMAIN}/sitemap.xml` }],
    });
    const cf = fakeCf({ zone: { id: 'zone-1', name: DOMAIN } });

    const result = await runService(brandConfig({ url: `https://app.${DOMAIN}`, gaLinked: true }), {
      gsc,
      cloudflare: cf,
    });

    assert.strictEqual(cf.calls[0].name, DOMAIN); // zone lookup at the APEX
    const post = cf.mutations().find((c) => c.httpMethod === 'POST');
    assert.strictEqual(post.body.name, 'app');
    assert.strictEqual(result.state.propertyUrl, `sc-domain:app.${DOMAIN}`);
  });

  // ─── GA association ──────────────────────────────────────────────────────────
  test('search: unconfirmed GA association warns with the associations URL (no API exists)', async () => {
    const gsc = fakeGsc({
      listSites: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }],
      listSitemaps: [{ path: SITEMAP_URL }],
    });

    const result = await runService(brandConfig(), { gsc });

    assert.strictEqual(result.status, 'warned');
    assert.match(result.output.gaLink.associationsUrl, /resource_id=sc-domain%3A/);
    assert.strictEqual(gsc.mutations().length, 0);
  });

  test('search: interactive GA-association is Enter-gated, confirm, asked even under --yes, stamps gaLinked, service passes', async (t) => {
    const gsc = fakeGsc({
      listSites: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }],
      listSitemaps: [{ path: SITEMAP_URL }],
    });

    // pressEnterToOpen launches through devkit's one opener, so stub it
    const opener = require('@omega.js/devkit/open');
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();
    const brandRoot = makeBrandRoot(FIXTURE_CONFIG);

    try {
      const run = runService(brandConfig(), { gsc, brandRoot, options: { env: ownEnv({ OMEGA_YES: '1' }) } });
      await tty.answer('Press Enter to open the Search Console associations page', '\r');
      await tty.answer(`Search Console associated with GA property ${GA_PROPERTY}?`, 'y\r');
      const result = await run;

      assert.strictEqual(result.status, 'success');
      // The confirm's ONE home is omega.json5 — nothing can re-check it
      assert.match(readConfigSource(brandRoot), /gaLinked: true/);
      assert.match(opened[0], /search\.google\.com\/search-console\/settings\/associations/);
      assert.strictEqual(gsc.mutations().length, 0);
    } finally {
      tty.close();
    }
  });

  test('search: no GA property configured → nothing to associate, no warn', async () => {
    const gsc = fakeGsc({
      listSites: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }],
      listSitemaps: [{ path: SITEMAP_URL }],
    });

    const result = await runService(brandConfig({ gaProperty: null }), { gsc });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output?.gaLink, undefined);
  });

  // ─── Sitemaps ────────────────────────────────────────────────────────────────
  test('search: missing sitemaps are submitted; existing ones are left alone', async () => {
    const gsc = fakeGsc({
      listSites: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }],
      listSitemaps: [],
      submitSitemap: { submitted: true },
    });

    const result = await runService(brandConfig({ gaLinked: true }), { gsc });

    const submits = gsc.callsTo('submitSitemap');
    assert.strictEqual(submits.length, 1);
    assert.deepStrictEqual(submits[0].args, [PROPERTY_URL, SITEMAP_URL]);
    assert.deepStrictEqual(ended(result), ['made']);
  });

  test('search: submitSitemap = false skips submission without reading', async () => {
    const config = brandConfig({ gaLinked: true });
    config.search.providers.searchConsole.submitSitemap = false;

    const gsc = fakeGsc({
      listSites: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }],
    });

    const result = await runService(config, {
      gsc,
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(gsc.callsTo('listSitemaps').length, 0);
  });

  test('search: brands without a web target have no sitemap to submit', async () => {
    const gsc = fakeGsc({
      listSites: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }],
    });

    const result = await runService(brandConfig({ targets: { backend: { type: 'backend' } }, gaLinked: true }), {
      gsc,
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(gsc.callsTo('listSitemaps').length, 0);
    assert.strictEqual(gsc.callsTo('submitSitemap').length, 0);
  });

  // ─── Dry-run ─────────────────────────────────────────────────────────────────
  test('search: a dry run on a brand with no property writes nothing, and each change is one "would" line and one planned entry', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const gsc = fakeGsc({ listSites: [], getVerificationToken: { token: TOKEN } });
    const cf = fakeCf();

    const result = await runService(brandConfig(), {
      gsc,
      cloudflare: cf,
      options: { dryRun: true },
    });

    assert.strictEqual(gsc.mutations().length, 0);
    assert.strictEqual(cf.mutations().length, 0);
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual([...new Set(ended(result, 'property'))], ['planned']);
    assert.deepStrictEqual(unsaid(result, lines), []);
  });

  test('search: a dry run plans each sitemap that is missing, and submits none', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const gsc = fakeGsc({ listSites: [{ siteUrl: PROPERTY_URL, permissionLevel: 'siteOwner' }], listSitemaps: [] });

    const result = await runService(brandConfig({ gaLinked: true }), { gsc, options: { dryRun: true } });

    assert.strictEqual(gsc.mutations().length, 0);
    assert.deepStrictEqual(ended(result), ['planned']);
    assert.deepStrictEqual(unsaid(result, lines), []);
  });

  test('search: an interactive run goes straight on from a domain Google calls verified already, with no wait', async (t) => {
    const gsc = fakeGsc({ ...NO_PROPERTY, verifySite: verifiedBefore });
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const result = await runService(brandConfig({ gaLinked: true }), { gsc, cloudflare: fakeCf() });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(gsc.callsTo('verifySite').length, 1);
    assert.deepStrictEqual(gsc.callsTo('addSite').map(({ args }) => args), [[PROPERTY_URL]]);
  });

  test('search: interactive run polls verification until DNS propagates, then adds the property', async () => {
    let verifies = 0;
    const gsc = fakeGsc({
      listSites: [],
      getVerificationToken: { token: TOKEN },
      verifySite: () => {
        verifies++;
        if (verifies === 1) notSpreadYet();
        return { site: { identifier: DOMAIN } };
      },
      addSite: { added: true },
      listSitemaps: [{ path: SITEMAP_URL }],
    });
    const cf = fakeCf();
    const tty = openTtyPrompt();

    try {
      const result = await runService(brandConfig({ gaLinked: true }), {
        gsc,
        cloudflare: cf,
        });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(verifies, 2); // initial attempt + the poll's first re-check
      assert.deepStrictEqual(gsc.callsTo('addSite')[0].args, [PROPERTY_URL]);
      assert.strictEqual(result.state.propertyUrl, PROPERTY_URL);
    } finally {
      tty.close();
    }
  });
});
