/**
 * Advertising service tests — domain presence + approval state against a
 * recording fake of the read-only Management API v2. Proves skip semantics
 * (including the de-ITW'd accountId — no company pub- default), the READY
 * converged read, the per-state warn ladder, the missing-site console
 * deep-link, and dry-run parity (the API has no writes at all).
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { setBrowserOpener } = require('@omega.js/devkit/flows');
const { OPERATIONS, DEFAULTS } = require('../src/config.js');
const service = require('../src/services/advertising/index.js');
const { makeBrandRoot, readConfigSource } = require('./lib/config-fixture.js');
const { openTtyPrompt } = require('./lib/interactive.js');

// Tests must never see real credentials from the shell environment
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;

const DOMAIN = 'fixture-brand.test';
const ACCOUNT_ID = 'pub-0000000000000000';
const CLIENT = `ca-${ACCOUNT_ID}`; // config carries the embed-ready ca-pub-… form
const SITES_URL = `https://adsense.google.com/adsense/u/0/${ACCOUNT_ID}/sites/list?url=${DOMAIN}`;

// ─── Fixtures ────────────────────────────────────────────────────────────────

function brandConfig({ url = `https://${DOMAIN}`, client = CLIENT } = {}) {
  return {
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url },
    advertising: { providers: { adsense: { client } } },
    targets: { web: { type: 'web' } },
  };
}

/** Recording fake GoogleAdsenseAPI — the v2 API is read-only, so every call is a read. */
function fakeAdsense({ sites = [] } = {}) {
  const api = { calls: [] };

  api.listSites = async (accountId) => {
    api.calls.push({ method: 'listSites', accountId });
    return structuredClone(sites);
  };

  return api;
}

/** Capture console.log lines around a run (the reported line is console output). */
function captureLog() {
  const lines = [];
  const original = console.log;
  console.log = (...args) => { lines.push(args.join(' ')); };
  return { lines, restore: () => { console.log = original; } };
}

function runService(config, { adsense, options = {}, brandRoot } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: brandRoot || '/tmp/omega-manager-adsense-unused', // the selection flow writes config/omega.json5 when given a real root
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.advertising,
    options,
    serviceData: {},
    adsenseApi: adsense,
  });
}

describe('advertising', () => {
  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('advertising: skips without Google credentials in .env', async () => {
    const result = await runService(brandConfig()); // no injected api → the creds check applies
    assert.strictEqual(result.status, 'skipped');
    // The shared setup contract's loud headless skip (#608): names both keys and the fix
    assert.match(result.reason, /GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET/);
    assert.deepStrictEqual(result.missingEnv, ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']);
  });

  // #527 — the adsense block has ONE switch, and it is the client id: `enabled`
  // was a SECOND polarity that stopped the manager managing the account while
  // the site kept serving ads off the same id. It is deleted; a config still
  // carrying it is an undeclared key the service never reads.
  test('advertising: a stray enabled = false does not skip — client presence is the only switch (#527)', async () => {
    const config = brandConfig();
    config.advertising.providers.adsense.enabled = false;

    const api = fakeAdsense({ sites: [{ domain: DOMAIN, state: 'READY', autoAdsEnabled: true }] });
    const result = await runService(config, { adsense: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.calls[0], { method: 'listSites', accountId: ACCOUNT_ID });
  });

  test('advertising: skips without brand.url', async () => {
    const result = await runService(brandConfig({ url: '' }), { adsense: fakeAdsense() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /brand\.url/);
  });

  test('advertising: a default Pages brand.url is no domain, so the service skips with the one reason before any API call', async () => {
    const api = fakeAdsense();

    const result = await runService(brandConfig({ url: 'https://dreamr-design.github.io/dreamr-web' }), { adsense: api });

    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage');
    assert.deepStrictEqual(api.calls, []);
  });

  test('advertising: skips without a client id — and the default carries no company account', async () => {
    const result = await runService(brandConfig({ client: null }), { adsense: fakeAdsense() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /advertising\.providers\.adsense\.client/);

    // omega-manager defaulted this to the company's shared pub- account — the
    // manager defaults layer must not seed the provider entry AT ALL (wave-5
    // F10: defaults merge under every brand, so a seeded section would defeat
    // the presence gate below)
    assert.strictEqual(DEFAULTS.advertising?.providers?.adsense, undefined);
  });

  test('advertising: NO provider entry = deliberate absence — skips before any account resolution (wave-5 F10)', async () => {
    // Build the config the way the real pipeline does: the manager DEFAULTS
    // merge under the brand file. The gate must survive that merge — a seeded
    // provider entry in DEFAULTS would resurrect it for every brand.
    const { deepMerge } = require('@omega.js/config');
    const authored = brandConfig();
    delete authored.advertising; // the brand never opted in
    const config = deepMerge(structuredClone(DEFAULTS), authored);
    assert.strictEqual(config.advertising?.providers?.adsense, undefined);

    const api = fakeAdsense();
    const result = await runService(config, { adsense: api });

    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no advertising\.providers\.adsense/);
    // The account-selection flow must never run — it lands a shared account
    // into the brand config, which is exactly the writeback this gate prevents.
    assert.strictEqual(api.calls.length, 0);
  });

  // ─── Site present ────────────────────────────────────────────────────────────
  test('advertising: READY site is a success with exactly one read', async () => {
    const api = fakeAdsense({ sites: [{ domain: DOMAIN, state: 'READY', autoAdsEnabled: true }] });

    const result = await runService(brandConfig(), { adsense: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(result.output.sites, { domain: DOMAIN, state: 'READY', autoAdsEnabled: true });
    assert.strictEqual(api.calls.length, 1);
    assert.deepStrictEqual(api.calls[0], { method: 'listSites', accountId: ACCOUNT_ID });
  });

  test('advertising: a www-prefixed AdSense entry matches the bare domain', async () => {
    const api = fakeAdsense({ sites: [{ domain: `www.${DOMAIN}`, state: 'READY', autoAdsEnabled: false }] });

    const result = await runService(brandConfig(), { adsense: api });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.sites.domain, `www.${DOMAIN}`);
  });

  // #631 — AdSense lists sites at the apex only, so the apex entry covers every
  // subdomain of it: a subdomain brand must read its parent's state, not warn
  // that it is missing.
  test('advertising: an apex AdSense entry covers a subdomain brand (#631)', async () => {
    const sub = `playground.${DOMAIN}`;
    const api = fakeAdsense({ sites: [{ domain: DOMAIN, state: 'GETTING_READY', autoAdsEnabled: true }] });

    const log = captureLog();
    let result;
    try {
      result = await runService(brandConfig({ url: `https://${sub}` }), { adsense: api });
    } finally {
      log.restore();
    }

    assert.strictEqual(result.status, 'warned'); // the matched entry's state is reported as-is
    assert.strictEqual(result.output.sites.domain, DOMAIN); // the matched entry's domain
    assert.strictEqual(result.output.sites.state, 'GETTING_READY');
    assert.strictEqual(result.output.sites.coveredBy, DOMAIN);
    // The reported line says the match is a parent, not the brand's own domain
    assert.ok(log.lines.some((line) => new RegExp(`${sub}.*is covered by.*${DOMAIN}`).test(line)), `expected a covered-by line, got:\n${log.lines.join('\n')}`);
  });

  test('advertising: a suffix that is not a parent domain does not cover the brand (#631)', async () => {
    const sub = `playground.${DOMAIN}`;
    const api = fakeAdsense({
      sites: [
        { domain: `not${DOMAIN}`, state: 'READY' }, // unrelated apex
        { domain: 'brand.test', state: 'READY' }, // a string suffix of fixture-brand.test, but not a parent
      ],
    });

    const result = await runService(brandConfig({ url: `https://${sub}` }), { adsense: api });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.sites.domain, sub);
    assert.strictEqual(result.output.sites.state, null);
  });

  test('advertising: non-READY approval states are warned, not failed', async () => {
    for (const state of ['GETTING_READY', 'REQUIRES_REVIEW', 'NEEDS_ATTENTION']) {
      const api = fakeAdsense({ sites: [{ domain: DOMAIN, state, autoAdsEnabled: false }] });

      const result = await runService(brandConfig(), { adsense: api });

      assert.strictEqual(result.status, 'warned', `state ${state} should warn`);
      assert.strictEqual(result.output.sites.state, state);
      assert.strictEqual(api.calls.length, 1);
    }
  });

  test('advertising: an unknown state is surfaced verbatim as a warning', async () => {
    const api = fakeAdsense({ sites: [{ domain: DOMAIN, state: 'SOME_FUTURE_STATE' }] });

    const result = await runService(brandConfig(), { adsense: api });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.sites.state, 'SOME_FUTURE_STATE');
  });

  // ─── Site missing ────────────────────────────────────────────────────────────
  test('advertising: missing site warns with the exact add-site console deep-link', async () => {
    const api = fakeAdsense({ sites: [{ domain: 'some-other-brand.test', state: 'READY' }] });

    const result = await runService(brandConfig(), { adsense: api });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.output.sites, { domain: DOMAIN, state: null, addUrl: SITES_URL });
    assert.strictEqual(api.calls.length, 1);
  });

  // ─── Dry-run ─────────────────────────────────────────────────────────────────
  test('advertising: dry-run behaves identically — the API has no writes at all', async () => {
    const ready = fakeAdsense({ sites: [{ domain: DOMAIN, state: 'READY', autoAdsEnabled: true }] });
    const readyResult = await runService(brandConfig(), { adsense: ready, options: { dryRun: true } });
    assert.strictEqual(readyResult.status, 'success');
    assert.strictEqual(ready.calls.length, 1);

    const missing = fakeAdsense();
    const missingResult = await runService(brandConfig(), { adsense: missing, options: { dryRun: true } });
    assert.strictEqual(missingResult.status, 'warned');
    assert.strictEqual(missingResult.output.sites.addUrl, SITES_URL);
    assert.strictEqual(missing.calls.length, 1);
  });

  // ─── Interactive account selection (config-landing flow) ─────────────────────
  test('setup: interactive run offers account selection and lands the client id in omega.json5', async () => {
    const api = fakeAdsense({ sites: [{ domain: DOMAIN, state: 'READY', autoAdsEnabled: true }] });
    api.listAccounts = async () => {
      api.calls.push({ method: 'listAccounts' });
      return [
        { name: 'accounts/pub-1111111111111111', displayName: 'Other Org' },
        { name: `accounts/${ACCOUNT_ID}`, displayName: 'Fixture Brand' },
      ];
    };
    const brandRoot = makeBrandRoot(`{
  // Fixture Brand — adsense writeback target
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  advertising: { providers: { adsense: {} } }, // client lands here
  targets: { web: { type: 'web' } },
}
`);
    setBrowserOpener(async () => true); // create-new is never picked, but a test must never launch a real browser
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig({ client: null }), { adsense: api, brandRoot });
      await tty.answer('Set up now?', '\r'); // Yes
      // Cursor lands on the brand match "Fixture Brand (pub-…)" — ENTER picks it
      await tty.answer('Select AdSense account:', '\r');
      const result = await run;

      assert.strictEqual(result.status, 'success'); // READY site via the landed account
      assert.deepStrictEqual(api.calls.at(-1), { method: 'listSites', accountId: ACCOUNT_ID });
      const written = readConfigSource(brandRoot);
      assert.ok(written.includes(`client: "${CLIENT}"`)); // ca-pub-… form, the schema's embed-ready value
      assert.ok(written.includes('// client lands here'));
    } finally {
      tty.close();
      setBrowserOpener(null);
    }
  });

  test('setup: Disable opts the provider out — never a false where the schema wants a string (cp268, #527)', async () => {
    const api = fakeAdsense();
    api.listAccounts = async () => [];
    const brandRoot = makeBrandRoot(`{
  // Fixture Brand — adsense disable target
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  advertising: { providers: { adsense: {} } }, // opted in, no client yet
  targets: { web: { type: 'web' } },
}
`);
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig({ client: null }), { adsense: api, brandRoot });
      // Arrow down twice: Yes → Skip → Disable (stop prompting)
      await tty.answer('Set up now?', '\x1B[B\x1B[B\r');
      const result = await run;

      assert.strictEqual(result.status, 'skipped');
      const written = readConfigSource(brandRoot);
      // Since #527 there is no `enabled` gate to land it on: Disable opts the
      // PROVIDER out (the chatsy/slapform shape), which the deliberate-absence
      // skip already honors on the next run.
      assert.ok(written.includes('adsense: false'), 'Disable opts the provider entry out');
      assert.ok(!written.includes('enabled: false'), 'the deleted gate is never resurrected by a writeback');
      assert.ok(!written.includes('client: false'), 'client (schema string) never receives a boolean');
    } finally {
      tty.close();
    }
  });

  test('sites: interactive run opens the add-site page and polls until the site appears', async () => {
    let listCalls = 0;
    const api = fakeAdsense();
    api.listSites = async (accountId) => {
      api.calls.push({ method: 'listSites', accountId });
      listCalls++;
      return listCalls === 1 ? [] : [{ domain: DOMAIN, state: 'READY' }];
    };
    const opened = [];
    setBrowserOpener(async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig(), { adsense: api });
      await tty.answer('Press Enter to open the AdSense sites page', '\r');
      const result = await run;

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(result.output.sites.state, 'READY');
      assert.deepStrictEqual(opened, [SITES_URL]);
      assert.strictEqual(listCalls, 2); // initial read + the poll's first re-check
    } finally {
      tty.close();
      setBrowserOpener(null);
    }
  });
});
