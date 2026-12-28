/**
 * Edge service tests: the read → diff → write reconciliation against a
 * recording fake API (the real client wraps fetch; these prove the diff
 * logic, skip semantics, subdomain filtering, the converged-zone zero-mutation
 * no-op, the dry-run guarantee, and what a write Cloudflare refuses does).
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, captureConsole, escapeRegex } = require('@omega.js/devkit/test');
const { setTimeout: delay } = require('node:timers/promises');

const { DEFAULTS } = require('../../../src/config.js');
const { CloudflareAPI } = require('../../../src/services/edge/lib/cloudflare-api.js');
const { buildRequiredRecords } = require('../../../src/services/edge/lib/dns-records-helpers.js');
const { loadBrand } = require('../../../src/lib/brand.js');
const { operationsOf, ended, wordsOf, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');
const {
  DOMAIN, ZONE, ROUTING, brandConfig, fakeApi, dnsZone, mailRouting, cloudflareFetch, handlerContext, runService, runOnly, convergedResponses, rumResponses,
  apiError, forbidden, serverError, missingRuleset, unconfirmedInbox,
} = require('../../lib/edge-fixture.js');
const { reversedKeys } = require('../../lib/reversed-keys.js');

// Tests must never see a real token from the shell environment
applyEnv({ CLOUDFLARE_TOKEN: undefined, SENDGRID_API_KEY: undefined });

// ─── Fixtures ────────────────────────────────────────────────────────────────

/**
 * SendGrid's live answer for `GET /v3/whitelabel/domains`: the domain-auth
 * record set, whose `mail_cname` data is the `u<id>.<whitelabel>` host every
 * SendGrid record is built from.
 */
const SENDGRID_DOMAINS = [{
  id: 7,
  domain: DOMAIN,
  valid: true,
  dns: {
    mail_cname: { host: `emailauth.${DOMAIN}`, data: 'u123.wl001.sendgrid.net', type: 'cname', valid: true },
    dkim1: { host: `s1._domainkey.${DOMAIN}`, data: 's1.domainkey.u123.wl001.sendgrid.net' },
    dkim2: { host: `s2._domainkey.${DOMAIN}`, data: 's2.domainkey.u123.wl001.sendgrid.net' },
  },
}];

/** Fake SendGrid client — the two reads dns-records makes. */
function fakeSendgrid({ domains = SENDGRID_DOMAINS, links = [] } = {}) {
  return {
    getAuthenticatedDomains: async () => (typeof domains === 'function' ? domains() : domains),
    getBrandedLinks: async () => (typeof links === 'function' ? links() : links),
  };
}

/** SendGrid out of service, as its client throws it: the answer of either read. */
function sendgridDown() {
  throw new Error('SendGrid API error (503): Service Unavailable');
}

// ─── What Cloudflare refuses ─────────────────────────────────────────────────

/** The converged zone with some of its settings at 'off', where the default config has each on. */
function settingsAt(responses, ids) {
  const read = 'GET /zones/zone-1/settings';
  return { ...responses, [read]: responses[read].map((setting) => (ids.includes(setting.id) ? { ...setting, value: 'off' } : setting)) };
}

/**
 * The steps that send one kind of write and are no rule list (those are in
 * rules.test.js), each with the one answer of the converged zone that drifted.
 */
const DRIFTED = {
  'zone-settings': (responses) => settingsAt(responses, ['ssl']),
  'rules-managed-transforms': (responses) => ({
    ...responses,
    'GET /zones/zone-1/managed_headers': {
      managed_request_headers: [{ id: 'add_visitor_location_headers', enabled: false }],
      managed_response_headers: [{ id: 'remove_x-powered-by_header', enabled: true }],
    },
  }),
  'speed-scheduled-tests': (responses) => ({
    ...responses,
    [`GET /zones/zone-1/speed_api/schedule/${encodeURIComponent(`https://${DOMAIN}`)}`]: { frequency: 'DAILY', region: 'us-central1' },
  }),
};

/**
 * The records omega requires that change by value, by type: the name, a value that
 * is wrong, the right ones, and the mailbox provider whose servers they are.
 */
const REQUIRED = {
  A: { wrong: '192.0.2.10', right: ['185.199.108.153'] },
  AAAA: { wrong: '2001:db8::10', right: ['2606:50c0:8000::153'] },
  MX: { wrong: 'mxa.mailgun.org', right: ['route1.mx.cloudflare.net', 'route2.mx.cloudflare.net', 'route3.mx.cloudflare.net'], provider: 'cloudflare' },
  CNAME: { name: `www.${DOMAIN}`, wrong: 'old-host.test', right: [DOMAIN] },
};

/** The brand's config, and a zone that keeps its records and is config's but for the record of `type`: it holds the wrong value, under the id `wrong`. */
function wrongRecord(type) {
  const { name = DOMAIN, wrong, provider } = REQUIRED[type];
  const config = brandConfig();
  if (provider) config.domain.email.providers = { [provider]: {} };
  const records = convergedResponses(config)['GET /zones/zone-1/dns_records'].filter((record) => record.type !== type);

  return { config, zone: dnsZone([...records, { id: 'wrong', type, name, content: wrong, ...(type === 'MX' ? { priority: 10 } : { proxied: true }) }]) };
}

/** A zone that keeps its records and is config's, with `servers` taking the domain's mail. */
const zoneWithMail = (config, ...servers) => dnsZone([
  ...convergedResponses(config)['GET /zones/zone-1/dns_records'],
  ...servers.map((content, index) => ({ id: `mail-${index}`, type: 'MX', name: DOMAIN, content, priority: 10, comment: 'Fixture mail' })),
]);

/** The mail routing of a zone that never had it, and the rule a run may make there. */
const neverHadMail = () => ({
  ...mailRouting(),
  [`GET ${ROUTING}/rules`]: [],
  [`GET ${ROUTING}/rules/catch_all`]: { enabled: false },
  [`POST ${ROUTING}/rules`]: {},
});

/** The brand's config with Cloudflare as the mailbox provider and one address to forward. */
function mailConfig() {
  const config = brandConfig();
  config.domain.email.providers = { cloudflare: {} };
  config.domain.email.forwarding = [{ from: 'support', to: 'help@corp.test' }];
  return config;
}

/**
 * Three reads whose failure must not pass for "off" or "not set", by step: the read,
 * and what the zone answers so that the step has something to write.
 */
const READS = {
  'email-routing': { read: `GET ${ROUTING}`, zone: () => neverHadMail() },
  'speed-scheduled-tests': {
    read: `GET /zones/zone-1/speed_api/schedule/${encodeURIComponent(`https://${DOMAIN}`)}`,
    zone: (responses) => DRIFTED['speed-scheduled-tests'](responses),
  },
  // `fonts` is one of the settings Cloudflare's list leaves out, so it has a read of its own
  'zone-settings': {
    read: 'GET /zones/zone-1/settings/fonts',
    zone: (responses) => ({
      'GET /zones/zone-1/settings': settingsAt(responses, ['ssl'])['GET /zones/zone-1/settings'].filter(({ id }) => id !== 'fonts'),
    }),
  },
};

/** The mail servers of the domain once a run is over. */
const mailServers = (zone) => zone.states.at(-1).filter(({ type, name }) => type === 'MX' && name === DOMAIN).map(({ content }) => content);

/** A zone that exists and holds nothing config asks for: each read of `config`'s zone answers, and each step has work. */
function emptyZoneResponses(config) {
  const responses = Object.values(DRIFTED).reduce((answers, drift) => drift(answers), convergedResponses(config));
  const phases = Object.keys(responses).filter((read) => read.endsWith('/entrypoint'));

  return {
    ...responses,
    ...Object.fromEntries(phases.map((read) => [read, missingRuleset])),
    ...rumResponses({ sites: [] }),
    'GET /zones/zone-1/dns_records': [],
    ...neverHadMail(),
  };
}

// A brand served from its GitHub Pages address owns no domain for the edge to manage.
const PAGES_URL = 'https://dreamr-design.github.io/dreamr-web';
const PAGES_REASON = 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage';

// ─── Interactive verification polls (fake TTY + stubbed browser) ─────────────

const opener = require('@omega.js/devkit/open');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { waitForOutput } = require('@omega.js/devkit/test/prompt-streams');

describe('edge', () => {
  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('edge: skips without CLOUDFLARE_TOKEN', async () => {
    const result = await runService(brandConfig(), undefined);
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /CLOUDFLARE_TOKEN/);
  });

  test('edge: edge.providers.cloudflare.enabled = false skips the service', async () => {
    const config = brandConfig();
    config.edge.providers.cloudflare.enabled = false;

    const result = await runService(config, fakeApi());
    assert.strictEqual(result.status, 'skipped');
  });

  test('edge: a default Pages brand.url is no domain, so setup skips with the one reason before any zone lookup', async () => {
    const api = fakeApi();
    const lookups = [];
    api.getZoneByName = async (name) => { lookups.push(name); return null; };
    api.getAllZones = async () => { lookups.push('*'); return []; };

    const result = await runService(brandConfig(PAGES_URL), api);

    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, PAGES_REASON);
    assert.deepStrictEqual(lookups, []);
    assert.deepStrictEqual(api.calls, []);
  });

  test('edge: a default Pages brand.url skips with the one reason even with no token and no client, and asks nothing', async () => {
    const tty = openTtyPrompt();
    try {
      const run = runService(brandConfig(PAGES_URL), undefined);
      // A prompt renders before the run could settle, so whichever comes first says whether it asked
      const asked = await Promise.race([run.then(() => false), waitForOutput(tty.streams, '?').then(() => true)]);

      assert.strictEqual(asked, false, 'no token ask, no setup ask: there is no domain to set up');
      const result = await run;
      assert.strictEqual(result.status, 'skipped');
      assert.strictEqual(result.reason, PAGES_REASON);
    } finally {
      tty.close();
    }
  });

  test('edge: subdomain project uses the parent zone and only runs zone, dns-records and the rule of its own API, which a brand with no backend has none of', async () => {
    const sub = `app.${DOMAIN}`;
    const config = brandConfig(`https://${sub}`);
    const api = fakeApi({
      zones: [ZONE],
      responses: {
        'GET /accounts': [{ id: 'acct-1' }],
        'GET /zones/zone-1/dns_records': [
          { id: 's1', type: 'A', name: sub, content: '185.199.108.153', proxied: true, comment: 'GitHub Pages IP' },
          { id: 's2', type: 'AAAA', name: sub, content: '2606:50c0:8000::153', proxied: true, comment: 'GitHub Pages IP' },
        ],
      },
    });

    const result = await runService(config, api);

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.state.zoneId, 'zone-1');
    assert.deepStrictEqual(api.mutations(), []);
    // Zone-level operations never ran
    for (const c of api.calls) {
      assert.ok(!/settings|rulesets|managed_headers|speed_api|email/.test(c.endpoint), `unexpected zone-level call: ${c.endpoint}`);
    }
  });

  // ─── Idempotency: the converged zone ─────────────────────────────────────────
  test('edge: fully converged zone is a zero-mutation no-op across all 13 operations', async () => {
    const config = brandConfig();
    const api = fakeApi({ zones: [ZONE], responses: convergedResponses(config) });

    const result = await runService(config, api);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(result.state.zoneId, 'zone-1');
  });

  // ─── Zone ────────────────────────────────────────────────────────────────────
  test('zone: missing zone is created; pending reports nameservers without any interactive wait', async () => {
    const ensureZone = require('../../../src/services/edge/ensure/zone.js');
    const api = fakeApi({
      zones: [],
      responses: {
        'GET /accounts': [{ id: 'acct-1' }],
        'POST /zones': { id: 'zone-new', status: 'pending', name_servers: ['a.ns.cloudflare.com', 'b.ns.cloudflare.com'] },
      },
    });

    const result = await ensureZone(handlerContext(brandConfig(), api));

    assert.strictEqual(result.state.zoneId, 'zone-new');
    assert.strictEqual(result.output.zone.status, 'pending');
    assert.deepStrictEqual(result.output.zone.nameservers, ['a.ns.cloudflare.com', 'b.ns.cloudflare.com']);
    assert.ok(api.call('POST', '/zones'));
  });

  test('zone: the resolved id lands in edge.providers.cloudflare.zone', async () => {
    const ensureZone = require('../../../src/services/edge/ensure/zone.js');
    const api = fakeApi({
      zones: [{ id: 'zone-1', name: DOMAIN, status: 'active' }],
      responses: { 'GET /accounts': [{ id: 'acct-1' }] },
    });
    const context = handlerContext(brandConfig(), api);

    const result = await ensureZone(context);

    // `omega purge` reads the id from config, where no Cloudflare token is in play
    assert.strictEqual(result.state.zoneId, 'zone-1');
    assert.match(readConfigSource(context.brandRoot), /zone: "zone-1"/);
  });

  test('zone: dry-run never creates', async () => {
    const ensureZone = require('../../../src/services/edge/ensure/zone.js');
    const api = fakeApi({ zones: [], responses: { 'GET /accounts': [{ id: 'acct-1' }] } });
    const context = handlerContext(brandConfig(), api, { options: { dryRun: true } });

    await ensureZone(context);

    assert.deepStrictEqual(ended(context), ['planned']);
    assert.deepStrictEqual(api.mutations(), []);
  });

  test('zone: a zone Cloudflare refuses to make is the one failed step, and the later steps add nothing', async () => {
    const api = fakeApi({ zones: [], responses: { 'GET /accounts': [{ id: 'acct-1' }] }, refuse: forbidden });

    const result = await runService(brandConfig(), api);

    assertRefusedAlone(result, 'zone', /Authentication error/);
    assert.strictEqual(result.warned, undefined);
  });

  test('zone: subdomain project with a missing parent zone CREATES the parent', async () => {
    const ensureZone = require('../../../src/services/edge/ensure/zone.js');
    const sub = `app.${DOMAIN}`;
    const api = fakeApi({
      zones: [],
      responses: {
        'GET /accounts': [{ id: 'acct-1' }],
        'POST /zones': { id: 'zone-parent', status: 'pending', name_servers: ['a.ns.cloudflare.com', 'b.ns.cloudflare.com'] },
      },
    });

    const result = await ensureZone(handlerContext(brandConfig(`https://${sub}`), api, {
      domain: sub,
      zoneDomain: DOMAIN,
      isSubdomainProject: true,
    }));

    // The zone POSTed is the PARENT, not the subdomain
    const create = api.call('POST', '/zones');
    assert.strictEqual(create.body.name, DOMAIN);
    assert.strictEqual(result.state.zoneId, 'zone-parent');
    assert.strictEqual(result.output.zone.status, 'pending');
    assert.deepStrictEqual(result.output.zone.nameservers, ['a.ns.cloudflare.com', 'b.ns.cloudflare.com']);
  });

  test('edge: dry-run with NO existing zone plans every op: zero API writes, no zones/null calls', async () => {
    // Ops after `zone` never call /zones/null/… while the zone doesn't exist yet.
    // fakeApi throws on any un-stubbed call, so this passing means only /accounts
    // was ever read.
    const api = fakeApi({ zones: [], responses: { 'GET /accounts': [{ id: 'acct-1' }] } });

    const result = await runService(brandConfig(), api, { dryRun: true });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.mutations(), []);

    const sub = fakeApi({ zones: [], responses: { 'GET /accounts': [{ id: 'acct-1' }] } });
    const subResult = await runService(brandConfig(`https://app.${DOMAIN}`), sub, { dryRun: true });
    assert.strictEqual(subResult.status, 'success');
    assert.deepStrictEqual(sub.mutations(), []);
  });

  test('edge: a dry run over a zone with everything still to make writes nothing, and each change is one "would" line and one planned entry', async (t) => {
    const config = brandConfig();
    config.domain.email.providers = { cloudflare: {} };
    config.domain.email.forwarding = [{ from: 'support', to: 'help@corp.test' }];
    const { cloudflare } = config.edge.providers;
    cloudflare.rules.configuration = [{ name: 'Fixture: Strict TLS', expression: 'true', settings: { ssl: 'strict' }, enabled: true }];
    cloudflare.workers = [{ name: 'api-proxy', script: 'omega-api-proxy.js', route: 'api.{ domain }/x*', env: {} }];
    const api = fakeApi({ zones: [ZONE], responses: emptyZoneResponses(config) });
    const lines = captureConsole(t);

    const result = await runService(config, api, { dryRun: true });

    assert.deepStrictEqual(api.mutations(), []);
    assert.deepStrictEqual([...new Set(ended(result))], ['planned']);
    assert.deepStrictEqual([...new Set(operationsOf(result.changes))], [
      'dns-records', 'email-routing', 'zone-settings', 'cache-rules', 'rules-managed-transforms', 'rules-redirect',
      'rules-configuration', 'rules-response-headers', 'rules-security', 'speed-scheduled-tests', 'web-analytics', 'workers',
    ]);
    assert.deepStrictEqual(unsaid(result, lines), []);
  });

  test('zone: subdomain missing-parent dry-run plans the parent create, zero mutations', async () => {
    const ensureZone = require('../../../src/services/edge/ensure/zone.js');
    const api = fakeApi({ zones: [], responses: { 'GET /accounts': [{ id: 'acct-1' }] } });
    const context = handlerContext(brandConfig(`https://app.${DOMAIN}`), api, {
      domain: `app.${DOMAIN}`,
      zoneDomain: DOMAIN,
      isSubdomainProject: true,
      options: { dryRun: true },
    });

    await ensureZone(context);

    assert.deepStrictEqual(ended(context), ['planned']);
    assert.deepStrictEqual(api.mutations(), []);
  });

  test('zone: a zone created this run is visible to later operations via serviceData', async () => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');
    const api = fakeApi({
      responses: { 'GET /zones/zone-fresh/dns_records': [] },
    });

    // zoneId null at setup time (zone didn't exist), zone op returned state
    const config = brandConfig();
    config.edge.providers.cloudflare.dns = null; // diff returns null — read is the point here
    await ensureDns(handlerContext(config, api, { zoneId: null, serviceData: { zoneId: 'zone-fresh' } }));

    assert.ok(api.call('GET', '/zones/zone-fresh/dns_records'));
  });

  test('the Cloudflare client lists every zone of an account that holds more than one page of them', async (t) => {
    const held = Array.from({ length: 120 }, (_, index) => ({ id: `zone-${index}`, name: `brand-${index}.test` }));
    t.mock.method(global, 'fetch', cloudflareFetch(fakeApi({ responses: { 'GET /zones': held } })));

    const zones = await new CloudflareAPI({ apiToken: 'cf-made-up' }).getAllZones();

    assert.deepStrictEqual(zones.map(({ id }) => id), held.map(({ id }) => id));
  });

  // ─── DNS records ─────────────────────────────────────────────────────────────
  test('dns helpers: platform records only — company extras (BIMI/DMARC reports) are config-gated', () => {
    // Default config: no BIMI, no SendGrid block, DMARC without report addresses
    const defaults = buildRequiredRecords(DOMAIN, brandConfig().edge.providers.cloudflare.dns, false, null);
    const names = defaults.map((r) => r.name);
    assert.ok(!names.some((n) => n.includes('_bimi')));
    assert.ok(!names.some((n) => n.includes('emailauth')));
    const dmarc = defaults.find((r) => r.name === `_dmarc.${DOMAIN}`);
    assert.strictEqual(dmarc.content, '"v=DMARC1; p=quarantine; pct=100"');

    // Everything configured: records appear with the configured values
    const full = buildRequiredRecords(DOMAIN, {
      spf: 'strict',
      dmarcPolicy: 'reject',
      spfIncludes: ['_spf.google.com'],
      dmarcReports: { rua: ['dmarc@corp.test'], ruf: ['forensics@corp.test'] },
      bimiLogo: 'https://cdn.corp.test/logo.svg',
      // NOT config: diffRecords folds this block in from the live
      // `GET /v3/whitelabel/domains` read before calling the builder
      sendgrid: { id: '123', whitelabel: 'wl001' },
      records: [{ type: 'TXT', name: '@', content: '"ahrefs-x"', comment: 'Ahrefs domain verification' }],
    }, false, 'privateemail');

    const byName = (n, t) => full.find((r) => r.name === n && (!t || r.type === t));
    assert.strictEqual(byName(DOMAIN, 'TXT').content, '"ahrefs-x"'); // custom record, @ resolved to the domain
    assert.strictEqual(byName(`_dmarc.${DOMAIN}`).content, '"v=DMARC1; p=reject; rua=mailto:dmarc@corp.test; ruf=mailto:forensics@corp.test; pct=100"');
    assert.strictEqual(byName(`default._bimi.${DOMAIN}`).content, '"v=BIMI1; l=https://cdn.corp.test/logo.svg"');
    assert.strictEqual(byName(`emailauth.${DOMAIN}`).content, 'u123.wl001.sendgrid.net');
    assert.strictEqual(byName(`s1._domainkey.${DOMAIN}`).content, 's1.domainkey.u123.wl001.sendgrid.net');
    assert.strictEqual(byName(`123.${DOMAIN}`).content, 'sendgrid.net');

    // the branded LINK host is the one SendGrid record that rides the proxy
    // — and only once SendGrid says the branding is VALID (the flip's own test
    // below). Unvalidated, it stays grey-clouded like every other SendGrid record.
    assert.strictEqual(byName(`emailurl.${DOMAIN}`).proxied, false, 'no validity in the block, no proxy');
    assert.strictEqual(byName(`emailauth.${DOMAIN}`).proxied, false);
    assert.strictEqual(byName(`123.${DOMAIN}`).proxied, false);
    assert.strictEqual(byName(`s1._domainkey.${DOMAIN}`).proxied, false);
    const spf = full.find((r) => r.type === 'TXT' && r.content.includes('v=spf1'));
    assert.ok(spf.content.includes('include:spf.privateemail.com'));
    assert.ok(spf.content.endsWith('-all"'));
    assert.strictEqual(full.filter((r) => r.type === 'MX').length, 2);
    // TXT customs are ADDITIVE: the apex verification token coexists with the
    // SPF default (a custom apex TXT must never suppress SPF)
    assert.strictEqual(full.filter((r) => r.type === 'TXT' && r.name === DOMAIN).length, 2);
  });

  // SendGrid serves NO certificate for `emailurl.<domain>`, so the record rides
  // Cloudflare's proxy for a click to land on HTTPS. But SendGrid VALIDATES it as
  // a CNAME to sendgrid.net, which a proxied record never answers, so the proxy
  // goes on only after.
  test('dns helpers: the branded link host is proxied only once SendGrid validates it', () => {
    const dnsConfig = (linkBrandingValid) => ({
      sendgrid: { id: '123', whitelabel: 'wl001', ...(linkBrandingValid === undefined ? {} : { linkBrandingValid }) },
    });
    const emailurl = (config) => buildRequiredRecords(DOMAIN, config, false, null)
      .find((r) => r.name === `emailurl.${DOMAIN}`);

    assert.strictEqual(emailurl(dnsConfig(true)).proxied, true, 'validated: the click lands on HTTPS at the edge');
    assert.strictEqual(emailurl(dnsConfig(false)).proxied, false, 'not validated: grey-cloud, or the CNAME lookup never resolves');
    assert.strictEqual(emailurl(dnsConfig()).proxied, false, 'and an unanswered read is a NO — a wrong proxy needs a hand edit to undo');
  });

  test('dns-records: the emailurl record follows SendGrid\'s link-branding validity', async () => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');

    const run = async (links) => {
      const api = fakeApi({
        responses: {
          'GET /zones/zone-1/dns_records': [],
          'POST /zones/zone-1/dns_records': { id: 'new' },
        },
      });
      await ensureDns(handlerContext(brandConfig(), api, { sendgridApi: fakeSendgrid({ links }) }));

      return api.calls.find((c) => c.method === 'POST' && c.body.name === `emailurl.${DOMAIN}`);
    };

    const validated = await run([{ domain: DOMAIN, subdomain: 'emailurl', valid: true }]);
    assert.strictEqual(validated.body.proxied, true, 'SendGrid resolved the CNAME — the proxy is safe to turn on');

    const pending = await run([{ domain: DOMAIN, subdomain: 'emailurl', valid: false }]);
    assert.strictEqual(pending.body.proxied, false, 'still validating — a proxied record would answer with Cloudflare IPs');

    const absent = await run([{ domain: 'other-brand.test', subdomain: 'emailurl', valid: true }]);
    assert.strictEqual(absent.body.proxied, false, 'another brand\'s branding says nothing about this one');
  });

  // The SendGrid record set is SendGrid's own observed fact about the domain, read
  // live per run, never a config copy: with domain auth passed and no
  // `dns.sendgrid` written, a copy would silently desire NO SendGrid records.
  test('dns-records: the SendGrid records are built from the live domain-auth read', async () => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');

    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/dns_records': [],
        'POST /zones/zone-1/dns_records': { id: 'new' },
      },
    });
    await ensureDns(handlerContext(brandConfig(), api, {
      sendgridApi: fakeSendgrid({ links: [{ domain: DOMAIN, subdomain: 'emailurl', valid: true }] }),
    }));

    const created = (name) => api.calls.find((c) => c.method === 'POST' && c.body.name === name);
    // Every record derives from mail_cname's u<id>.<whitelabel> host
    assert.strictEqual(created(`emailauth.${DOMAIN}`).body.content, 'u123.wl001.sendgrid.net');
    assert.strictEqual(created(`123.${DOMAIN}`).body.content, 'sendgrid.net', 'the owner CNAME is named for the id');
    assert.strictEqual(created(`s1._domainkey.${DOMAIN}`).body.content, 's1.domainkey.u123.wl001.sendgrid.net');
    assert.strictEqual(created(`s2._domainkey.${DOMAIN}`).body.content, 's2.domainkey.u123.wl001.sendgrid.net');
    assert.strictEqual(created(`emailurl.${DOMAIN}`).body.proxied, true, 'links reported valid — the branded link rides the proxy');
  });

  // No answer is a LOUD skip: without `emailurl.<domain>` the flip that proxies it
  // once SendGrid validates the link can never engage.
  test('dns-records: an unanswered SendGrid read skips the SendGrid records and says why', async (t) => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');
    const lines = captureConsole(t);

    const run = async (extra) => {
      const api = fakeApi({
        responses: {
          'GET /zones/zone-1/dns_records': [],
          'POST /zones/zone-1/dns_records': { id: 'new' },
        },
      });
      const result = await ensureDns(handlerContext(brandConfig(), api, extra));
      const logs = lines.splice(0).join('\n');
      const sendgridRecords = api.calls.filter((c) =>
        c.method === 'POST' && /^(emailauth|emailurl|123|s[12]\._domainkey)\./.test(c.body.name),
      );
      return { result, logs, sendgridRecords, api };
    };

    // No SENDGRID_API_KEY (deleted for this file) and no injected client
    const noKey = await run({});
    assert.strictEqual(noKey.sendgridRecords.length, 0, 'nothing to build the host from');
    assert.match(noKey.logs, /SendGrid records skipped: no /);
    assert.match(noKey.logs, /SENDGRID_API_KEY/);
    assert.ok(noKey.api.calls.some((c) => c.method === 'POST' && c.body.name === DOMAIN), 'the platform records still land');

    // The account authenticates other domains, but not this brand's
    const noDomain = await run({
      sendgridApi: fakeSendgrid({ domains: [{ domain: 'other-brand.test', dns: { mail_cname: { data: 'u9.wl9.sendgrid.net' } } }] }),
    });
    assert.strictEqual(noDomain.sendgridRecords.length, 0);
    assert.match(noDomain.logs, /no authenticated domain for /);
    assert.match(noDomain.logs, new RegExp(escapeRegex(DOMAIN)));

    // A mail_cname that is not the u<id>.<whitelabel> shape — the warning names it
    const malformed = await run({
      sendgridApi: fakeSendgrid({ domains: [{ domain: DOMAIN, dns: { mail_cname: { data: 'em1234.fixture-brand.test' } } }] }),
    });
    assert.strictEqual(malformed.sendgridRecords.length, 0, 'a guessed host would poison every SendGrid record');
    assert.match(malformed.logs, /domain-auth host /);
    assert.match(malformed.logs, /em1234\.fixture-brand\.test/);

    // An unreachable SendGrid is survivable: the zone still reconciles, and the step warns with SendGrid's reason
    const unreachable = await run({ sendgridApi: fakeSendgrid({ domains: sendgridDown }) });
    assert.strictEqual(unreachable.sendgridRecords.length, 0);
    assert.ok(unreachable.api.calls.some((c) => c.method === 'POST' && c.body.name === DOMAIN), 'the platform records still land');
    assert.match(unreachable.logs, /could not read the domain authentication/);
    assert.match(unreachable.logs, /503/);
    assert.strictEqual(unreachable.result.status, 'warned');
    assert.match(unreachable.result.reason, /SendGrid.*503/);
  });

  test('dns-records: a branded-link read SendGrid does not answer warns with its reason, never as a link it has not validated', async (t) => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');
    const lines = captureConsole(t);
    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/dns_records': [],
        'POST /zones/zone-1/dns_records': { id: 'new' },
      },
    });

    const result = await ensureDns(handlerContext(brandConfig(), api, { sendgridApi: fakeSendgrid({ links: sendgridDown }) }));

    assert.strictEqual(result.status, 'warned');
    assert.match(result.reason, /SendGrid.*503/);
    assert.doesNotMatch([result.reason, ...lines].join('\n'), /has not validated/);
    const created = api.calls.find((c) => c.method === 'POST' && c.body.name === `emailurl.${DOMAIN}`);
    assert.strictEqual(created.body.proxied, false, 'nothing says the link is confirmed, so its record stays off the proxy');
  });

  test('dns-records: a branded-link read SendGrid does not answer leaves a proxied record on the proxy', async (t) => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');
    captureConsole(t);
    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/dns_records': [{ id: 'rec-link', type: 'CNAME', name: `emailurl.${DOMAIN}`, content: 'sendgrid.net', ttl: 1, proxied: true }],
        'POST /zones/zone-1/dns_records': { id: 'new' },
        'PATCH /zones/zone-1/dns_records/rec-link': {},
      },
    });

    const result = await ensureDns(handlerContext(brandConfig(), api, { sendgridApi: fakeSendgrid({ links: sendgridDown }) }));

    assert.strictEqual(result.status, 'warned');
    assert.match(result.reason, /SendGrid.*503/);
    const patched = api.calls.filter((c) => c.method === 'PATCH' && c.endpoint.endsWith('rec-link'));
    assert.ok(patched.every((c) => c.body.proxied === true), 'confirmed links keep their HTTPS through an outage of SendGrid');
  });

  // config is not a fallback for the live read. A brand that still carries
  // the deleted `dns.sendgrid` block must build NOTHING from it — the stale copy
  // is exactly what pointed omega-brand's records at the wrong host.
  test('dns-records: a leftover dns.sendgrid config block never builds records', async () => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');
    const config = brandConfig();
    config.edge.providers.cloudflare.dns.sendgrid = { id: '999', whitelabel: 'stale' };

    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/dns_records': [],
        'POST /zones/zone-1/dns_records': { id: 'new' },
      },
    });

    // Live read answers NOTHING (no key, no client injected)
    await ensureDns(handlerContext(config, api, {}));

    const created = api.calls.filter((c) => c.method === 'POST').map((c) => c.body.name);
    assert.ok(!created.some((n) => /^(emailauth|emailurl|999|s[12]\._domainkey)\./.test(n)), 'the stale copy desired nothing');
    assert.ok(created.includes(DOMAIN), 'the platform records still land');
  });

  // the wait is for a branding that EXISTS and has not validated
  // yet. A host with no branding at all gets one from the campaigns service
  // later in the same walk, so waiting on it HERE would never end.
  test('dns-records: no link branding at all skips the wait and points at the campaigns service', async (t) => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');

    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/dns_records': [],
        'POST /zones/zone-1/dns_records': { id: 'new' },
      },
    });

    // A TTY is available: an entry that EXISTS holds the walk here, so a
    // handler that finishes inside the beat is one that never started waiting.
    const tty = openTtyPrompt();
    let result;
    const lines = captureConsole(t);
    try {
      const run = ensureDns(handlerContext(brandConfig(), api, {
        sendgridApi: fakeSendgrid({ links: [{ domain: 'other-brand.test', subdomain: 'emailurl', valid: true }] }),
      }));
      const raced = await Promise.race([run, delay(750, 'WAITED')]);
      if (raced === 'WAITED') {
        await tty.answer('(enter)=check now, (s)=skip', 's'); // release it, then fail
        await run;
      }
      result = raced;
    } finally {
      tty.close();
    }
    const logs = lines.join('\n');

    assert.notStrictEqual(result, 'WAITED', 'the branding arrives from the campaigns service — a wait on it here would never end');
    const created = api.calls.find((c) => c.method === 'POST' && c.body.name === `emailurl.${DOMAIN}`);
    assert.strictEqual(created.body.proxied, false, 'branding that does not exist never rides the proxy');
    assert.notStrictEqual(result?.status, 'warned', 'nothing is PENDING: there is no branding to validate');
    assert.match(logs, /SendGrid has no link branding for that host yet/);
    assert.match(logs, /campaigns service creates and validates it later in this run/, 'the line names who creates it');
  });

  test('dns-records: drift creates missing, updates SPF enforcement, deletes obsolete MX + wrong A', async () => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');
    const config = brandConfig();
    config.domain.email.providers = { cloudflare: {} };

    const { responses } = dnsZone([
      // Wrong A content → replaced (the right one, then the delete)
      { id: 'a1', type: 'A', name: DOMAIN, content: '1.2.3.4', proxied: true, comment: 'GitHub Pages IP' },
      // SPF with soft enforcement while config says strict → content update
      { id: 't1', type: 'TXT', name: DOMAIN, content: '"v=spf1 include:_spf.google.com include:sendgrid.net include:_spf.mx.cloudflare.net ~all"', comment: 'SPF policy' },
      // Mailgun MX while provider is cloudflare → obsolete
      { id: 'm1', type: 'MX', name: DOMAIN, content: 'mxa.mailgun.org', priority: 10, comment: 'Squarespace email forwarding' },
    ]);
    const api = fakeApi({ responses });

    const context = handlerContext(config, api);
    await ensureDns(context);

    // Creates: A, AAAA, www CNAME, DMARC and Cloudflare's three MX
    const sent = (method) => api.mutations().filter((call) => call.method === method).length;
    assert.deepStrictEqual([sent('POST'), sent('PATCH'), sent('DELETE')], [7, 1, 2]);
    assert.deepStrictEqual(ended(context), Array(10).fill('made'), 'one change for each record that differs');

    const patched = api.call('PATCH', '/zones/zone-1/dns_records/t1');
    assert.ok(patched.body.content.endsWith('-all"'));
    // No SendGrid/BIMI records invented (not configured)
    const created = api.calls.filter((c) => c.method === 'POST').map((c) => c.body.name);
    assert.ok(!created.some((n) => n.includes('emailauth') || n.includes('_bimi')));
  });

  // ─── A record that changes its value ─────────────────────────────────────────
  for (const [type, { name = DOMAIN, right }] of Object.entries(REQUIRED)) {
    test(`dns-records: a wrong ${type} is right after one run and its name never without one, and the next run writes nothing`, async () => {
      const { config, zone } = wrongRecord(type);
      const api = fakeApi({ zones: [ZONE], responses: zone.responses });

      const first = await runOnly('dns-records', config, api);

      assert.strictEqual(first.status, 'success');
      const at = (records) => records.filter((record) => record.type === type && record.name === name);
      assert.deepStrictEqual(at(zone.states.at(-1)).map(({ content }) => content).toSorted(), right);
      assert.ok(zone.states.every((records) => at(records).length > 0), JSON.stringify(zone.states.map(at)));
      if (type === 'CNAME') {
        assert.ok(!api.mutations().some(({ method }) => method === 'DELETE'), 'an alias is never deleted');
        assert.strictEqual(at(zone.states.at(-1))[0].id, 'wrong', 'it is corrected in place');
      }

      const before = api.mutations().length;
      const second = await runOnly('dns-records', config, api);
      assert.strictEqual(second.status, 'success');
      assert.deepStrictEqual(api.mutations().slice(before), []);
    });
  }

  // Of the three mail servers one alone is refused: the old one waits for all of them
  for (const type of ['A', 'AAAA', 'MX']) {
    test(`dns-records: a right ${type} refused leaves the wrong one in place, and fails the step`, async () => {
      const { config, zone } = wrongRecord(type);
      const api = fakeApi({
        zones: [ZONE],
        responses: zone.responses,
        refuse: ({ method, body }) => { if (method === 'POST' && body.content === REQUIRED[type].right.at(-1)) forbidden(); },
      });

      const result = await runOnly('dns-records', config, api);

      assertRefusedAlone(result, 'dns-records', /Authentication error/);
      assert.ok(zone.states.at(-1).some(({ id }) => id === 'wrong'), 'the zone still holds the old one');
    });
  }

  test('dns-records: a zone with more records than Cloudflare lists in a page has each one seen, so a second run writes nothing', async () => {
    const config = brandConfig();
    config.edge.providers.cloudflare.dns.records = Array.from({ length: 120 }, (_, index) => ({
      type: 'TXT', name: `note-${index}.${DOMAIN}`, content: `"note ${index}"`, comment: 'Fixture note',
    }));
    const zone = dnsZone([]);
    const api = fakeApi({ zones: [ZONE], responses: zone.responses });

    await runOnly('dns-records', config, api);
    const written = api.mutations().length;
    assert.ok(zone.states.at(-1).length > 120, 'the first run made them all');

    const second = await runOnly('dns-records', config, api);

    assert.strictEqual(second.status, 'success');
    assert.deepStrictEqual(api.mutations().slice(written), []);
  });

  test('dns-records: a mail server omega does not know stays alone at the domain, and the step warns and names it', async () => {
    const config = brandConfig();
    config.domain.email.providers = { cloudflare: {} };
    const zone = zoneWithMail(config, 'mx.corp-mail.test');

    const result = await runOnly('dns-records', config, fakeApi({ zones: [ZONE], responses: zone.responses }));

    assert.deepStrictEqual(mailServers(zone), ['mx.corp-mail.test']);
    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['dns-records']);
    assert.match(result.warned[0].reason, /mx\.corp-mail\.test/);
  });

  test('dns-records: a move to another mail provider beside a server omega does not know deletes none of the old servers, and the warning names all that stay', async () => {
    const held = ['mx1.privateemail.com', 'mx2.privateemail.com', 'mail.old-host.test'];
    const config = mailConfig();
    const zone = zoneWithMail(config, ...held);
    const api = fakeApi({ zones: [ZONE], responses: zone.responses });

    for (const round of ['the first run', 'the next run']) {
      const result = await runOnly('dns-records', config, api);

      assert.deepStrictEqual(mailServers(zone), held, round);
      assert.strictEqual(result.failed, undefined, round);
      assert.deepStrictEqual(operationsOf(result.warned), ['dns-records'], round);
      for (const server of held) assert.ok(result.warned[0].reason.includes(server), `${round}: ${result.warned[0].reason}`);
    }
  });

  test('email-routing: mail routing is not turned on beside a mail server omega does not know, and the step warns and names it', async () => {
    const config = mailConfig();
    const zone = zoneWithMail(config, 'mx.corp-mail.test');
    const api = fakeApi({ zones: [ZONE], responses: Object.assign(zone.responses, neverHadMail()) });

    const result = await runOnly(['dns-records', 'email-routing'], config, api);

    assert.deepStrictEqual(api.mutations().filter(({ endpoint }) => endpoint.startsWith(ROUTING)), []);
    assert.deepStrictEqual(mailServers(zone), ['mx.corp-mail.test']);
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['dns-records', 'email-routing']);
    assert.match(result.warned[1].reason, /mx\.corp-mail\.test/);
  });

  for (const [label, held] of [['the zone holds', ['mx.corp-mail.test']], ['this run makes', []]]) {
    test(`email-routing: mail routing is not turned on beside a mail server the brand writes in dns.records and ${label}, and the step warns and names it`, async () => {
      const config = mailConfig();
      config.edge.providers.cloudflare.dns.records = [{ type: 'MX', name: '@', content: 'mx.corp-mail.test', priority: 10, comment: 'Fixture mail' }];
      const zone = zoneWithMail(config, ...held);
      const api = fakeApi({ zones: [ZONE], responses: Object.assign(zone.responses, neverHadMail()) });

      const result = await runOnly(['dns-records', 'email-routing'], config, api);

      assert.deepStrictEqual(api.mutations().filter(({ endpoint }) => endpoint.startsWith(ROUTING)), []);
      assert.ok(mailServers(zone).includes('mx.corp-mail.test'));
      assert.strictEqual(result.failed, undefined);
      const waits = result.warned?.find(({ operation }) => operation === 'email-routing');
      assert.match(waits?.reason ?? '', /mx\.corp-mail\.test/);
    });
  }

  test('email-routing: mail routing is not turned on when the zone\'s records may not be read, and the step says so', async () => {
    const config = mailConfig();
    const responses = { ...convergedResponses(config), ...neverHadMail(), 'GET /zones/zone-1/dns_records': forbidden };
    const api = fakeApi({ zones: [ZONE], responses });

    const result = await runOnly(['dns-records', 'email-routing'], config, api);

    assert.deepStrictEqual(api.mutations(), []);
    assert.deepStrictEqual(operationsOf(result.failed), ['dns-records']);
    assert.deepStrictEqual(operationsOf(result.warned), ['email-routing']);
    assert.match(result.warned[0].reason, /DNS records could not be read/);
  });

  // ─── A brand's own record ────────────────────────────────────────────────────
  for (const [label, own, kept] of [
    ['a mail server written with a dot at its end', { type: 'MX', name: '@', content: 'mx.corp-mail.test.', priority: 10 }, 'mx.corp-mail.test'],
    ['an IPv6 address written long', { type: 'AAAA', name: '@', content: '2001:0db8:0000:0000:0000:0000:0000:0010' }, '2001:db8::10'],
  ]) {
    test(`dns-records: ${label} is the one the zone holds, so it is made once and the next run writes nothing`, async () => {
      const config = brandConfig();
      config.edge.providers.cloudflare.dns.records = [own];
      const zone = dnsZone([]);
      const api = fakeApi({ zones: [ZONE], responses: zone.responses });

      await runOnly('dns-records', config, api);
      const written = api.mutations().length;
      const second = await runOnly('dns-records', config, api);

      assert.strictEqual(second.status, 'success');
      assert.deepStrictEqual(api.mutations().slice(written), []);
      const held = zone.states.at(-1).filter(({ type, name }) => type === own.type && name === DOMAIN);
      assert.deepStrictEqual(held.map(({ content }) => content), [kept]);
    });
  }

  test('dns-records: a brand\'s own CAA counts as there once the name holds one, whatever its value, so nothing is written', async () => {
    const config = brandConfig();
    config.edge.providers.cloudflare.dns.records = [{ type: 'CAA', name: '@', content: '0 issue "pki.goog"' }];
    const records = convergedResponses(config)['GET /zones/zone-1/dns_records'];
    const zone = dnsZone([...records, { id: 'caa', type: 'CAA', name: DOMAIN, content: '0 issue "letsencrypt.org"' }]);
    const api = fakeApi({ zones: [ZONE], responses: zone.responses });

    const result = await runOnly('dns-records', config, api);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.mutations(), []);
  });

  for (const [label, own, name] of [
    ['address where omega wants an alias', { type: 'A', name: 'www', content: '192.0.2.4' }, `www.${DOMAIN}`],
    ['alias where omega wants addresses', { type: 'CNAME', name: '@', content: 'brand-site.pages.dev' }, DOMAIN],
  ]) {
    /** The brand's config with that record of its own, over `records`, and what stands at the name in one state of the zone. */
    const ownRecord = (records, refuse) => {
      const config = brandConfig();
      config.edge.providers.cloudflare.dns.records = [own];
      const zone = dnsZone(records);
      const at = (state) => state.filter((record) => record.name === name && ['A', 'AAAA', 'CNAME'].includes(record.type)).map(({ type, content }) => [type, content]);
      return { config, zone, at, api: fakeApi({ zones: [ZONE], responses: zone.responses, refuse }) };
    };
    const omegaRan = () => convergedResponses(brandConfig())['GET /zones/zone-1/dns_records'];

    test(`dns-records: a brand's own ${label} stands on a new zone, omega's is not asked for, and the next run writes nothing`, async () => {
      const { config, zone, at, api } = ownRecord([]);

      const first = await runOnly('dns-records', config, api);

      assert.strictEqual(first.status, 'success');
      assert.deepStrictEqual(at(zone.states.at(-1)), [[own.type, own.content]]);

      const written = api.mutations().length;
      await runOnly('dns-records', config, api);
      assert.deepStrictEqual(api.mutations().slice(written), []);
    });

    test(`dns-records: a brand's own ${label} takes the place of what omega made there in one change, and the next run writes nothing`, async () => {
      const { config, zone, at, api } = ownRecord(omegaRan());

      const first = await runOnly('dns-records', config, api);

      assert.strictEqual(first.status, 'success');
      assert.deepStrictEqual(ended(first), ['made'], 'the old ones and the new one go in one change');
      assert.deepStrictEqual(at(zone.states.at(-1)), [[own.type, own.content]]);
      assert.ok(zone.states.every((state) => at(state).length > 0), 'the name was never without a record');

      const written = api.mutations().length;
      await runOnly('dns-records', config, api);
      assert.deepStrictEqual(api.mutations().slice(written), []);
    });

    test(`dns-records: a brand's own ${label} that Cloudflare refuses takes nothing away`, async () => {
      const { config, zone, api } = ownRecord(omegaRan(), forbidden);

      const result = await runOnly('dns-records', config, api);

      assertRefusedAlone(result, 'dns-records', /Authentication error/);
      assert.ok(api.mutations().length > 0, 'the change was sent');
      assert.deepStrictEqual(zone.states.at(-1), omegaRan());
    });
  }

  for (const [label, providers] of [['no provider picked', {}], ['a provider picked', { cloudflare: {} }]]) {
    test(`dns-records: a mail server the brand writes in dns.records is made beside its first one, with ${label}`, async () => {
      const config = brandConfig();
      config.domain.email.providers = providers;
      config.edge.providers.cloudflare.dns.records = ['mx1', 'mx2'].map((host) => ({
        type: 'MX', name: '@', content: `${host}.corp-mail.test`, priority: 10, comment: 'Fixture mail',
      }));
      const zone = zoneWithMail(config, 'mx1.corp-mail.test');
      const api = fakeApi({ zones: [ZONE], responses: zone.responses });

      const first = await runOnly('dns-records', config, api);

      assert.strictEqual(first.failed, undefined);
      for (const server of ['mx1.corp-mail.test', 'mx2.corp-mail.test']) assert.ok(mailServers(zone).includes(server), server);

      const written = api.mutations().length;
      await runOnly('dns-records', config, api);
      assert.deepStrictEqual(api.mutations().slice(written), []);
    });
  }

  test('dns-records: dry-run plans each record with zero mutations', async () => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');
    const api = fakeApi({
      responses: { 'GET /zones/zone-1/dns_records': [] },
    });
    const context = handlerContext(brandConfig(), api, { options: { dryRun: true } });

    await ensureDns(context);

    assert.deepStrictEqual(api.mutations(), []);
    // A, AAAA, www, SPF, DMARC (no email provider → no MX)
    assert.deepStrictEqual(ended(context), Array(5).fill('planned'));
  });

  test('dns-records: one record Cloudflare refuses fails the step by name, and the others are made', async () => {
    const api = fakeApi({
      zones: [ZONE],
      responses: { 'GET /zones/zone-1/dns_records': [], 'POST /zones/zone-1/dns_records': { id: 'new' } },
      refuse: ({ body }) => { if (body.name === `www.${DOMAIN}`) forbidden(); },
    });

    const result = await runOnly('dns-records', brandConfig(), api);

    assertRefusedAlone(result, 'dns-records', /Authentication error/);
    assert.strictEqual(wordsOf(result, 'made').length, 4, 'every record but the refused one');
    const [refused, ...others] = wordsOf(result, 'failed');
    assert.deepStrictEqual(others, []);
    assert.ok(refused.includes(`www.${DOMAIN}`), refused);
  });

  // The domain-auth read is a READ, so a dry run does it too and plans the
  // records it found.
  test('dns-records: dry-run reads SendGrid live and names the host in the plan', async (t) => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');
    const api = fakeApi({
      responses: { 'GET /zones/zone-1/dns_records': [] },
    });

    const lines = captureConsole(t);
    const context = handlerContext(brandConfig(), api, {
      options: { dryRun: true },
      sendgridApi: fakeSendgrid({ links: [{ domain: DOMAIN, subdomain: 'emailurl', valid: true }] }),
    });
    await ensureDns(context);
    const logs = lines.join('\n');

    assert.deepStrictEqual(api.mutations(), []);
    // The 5 platform records + emailauth, the owner CNAME, emailurl, 2 DKIM keys
    assert.deepStrictEqual(ended(context), Array(10).fill('planned'));
    assert.match(logs, /SendGrid domain auth read live: u123\.wl001\.sendgrid\.net/);
  });

  // ─── Zone settings ───────────────────────────────────────────────────────────
  test('zone-settings: patches exactly the drifted editable settings; read-only drift is skipped', async () => {
    const ensureSettings = require('../../../src/services/edge/ensure/zone-settings.js');
    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/settings': [
          { id: 'ssl', value: 'off', editable: true },          // drifted → PATCH
          { id: 'waf', value: 'on', editable: false },          // drifted but read-only → skipped
          { id: 'brotli', value: 'on', editable: true },        // converged
          { id: 'speed_brain', value: 'on', editable: true },   // addons present in bulk → no extra GET
          { id: 'fonts', value: 'on', editable: true },
        ],
        'PATCH /zones/zone-1/settings/ssl': {},
      },
    });

    const context = handlerContext(brandConfig(), api);
    await ensureSettings(context);

    assert.deepStrictEqual(ended(context), ['made']);
    assert.strictEqual(api.mutations().length, 1);
    assert.deepStrictEqual(api.call('PATCH', '/zones/zone-1/settings/ssl').body, { value: 'full' });
  });

  test('zone-settings: one setting of three refused is named, and the other two are written', async () => {
    const config = brandConfig();
    const settings = '/zones/zone-1/settings';
    const api = fakeApi({
      zones: [ZONE],
      responses: { ...settingsAt(convergedResponses(config), ['ssl', 'brotli', 'http3']), [`PATCH ${settings}/ssl`]: {}, [`PATCH ${settings}/http3`]: {} },
      refuse: ({ endpoint }) => {
        if (endpoint === `${settings}/brotli`) throw apiError([{ code: 1015, message: 'Not allowed to edit setting for brotli' }], 403);
      },
    });

    const result = await runOnly('zone-settings', config, api);

    assertRefusedAlone(result, 'zone-settings', /Not allowed to edit setting for brotli/);
    const [refused, ...others] = wordsOf(result, 'failed');
    assert.deepStrictEqual(others, []);
    assert.match(refused, /brotli/);
    assert.deepStrictEqual(ended(result).toSorted(), ['failed', 'made', 'made']);
    assert.deepStrictEqual(api.mutations().map(({ endpoint }) => endpoint).toSorted(), ['brotli', 'http3', 'ssl'].map((id) => `${settings}/${id}`));
  });

  // ─── A read Cloudflare refuses, where the answer could pass for "off" ────────
  for (const [step, { read, zone }] of Object.entries(READS)) {
    for (const [code, refusal, reason, goesOn] of [[403, forbidden, /Authentication error/, true], [500, serverError, /Internal server error/, false]]) {
      test(`${step}: its read answered with ${code} stops the step, nothing is written, and the run ${goesOn ? 'goes on to find what else the token lacks' : 'ends there'}`, async () => {
        const config = mailConfig();
        const responses = convergedResponses(config);
        const api = fakeApi({ zones: [ZONE], responses: { ...responses, ...zone(responses), [read]: refusal } });

        const result = await runOnly(step, config, api);

        assert.deepStrictEqual(api.mutations(), []);
        assert.strictEqual(result.status, 'error');
        assert.deepStrictEqual(operationsOf(result.failed), [step]);
        assert.match(result.failed[0].reason, reason);
        assert.strictEqual(Boolean(result.goOn), goesOn);
      });
    }
  }

  // ─── A write Cloudflare refuses, for each step that sends one kind ───────────
  for (const [step, drift] of Object.entries(DRIFTED)) {
    test(`${step}: a write Cloudflare refuses fails the step, and the service, with Cloudflare's reason`, async () => {
      const config = brandConfig();
      const api = fakeApi({ zones: [ZONE], responses: drift(convergedResponses(config)), refuse: forbidden });

      const result = await runOnly(step, config, api);

      assert.strictEqual(api.mutations().length, 1, 'the write was sent');
      assertRefusedAlone(result, step, /Authentication error/);
    });
  }

  test('zone-settings: an object setting with its keys in another order is left alone, and one nested value that differs is patched', async () => {
    const ensureSettings = require('../../../src/services/edge/ensure/zone-settings.js');
    const config = brandConfig();
    const desired = config.edge.providers.cloudflare.settings.security_header;
    const settingsHolding = (value) => fakeApi({
      responses: {
        'GET /zones/zone-1/settings': [
          { id: 'security_header', value, editable: true },
          { id: 'speed_brain', value: 'on', editable: true },
          { id: 'fonts', value: 'on', editable: true },
        ],
        'PATCH /zones/zone-1/settings/security_header': {},
      },
    });

    const reordered = settingsHolding(reversedKeys(desired));
    await ensureSettings(handlerContext(config, reordered));
    assert.deepStrictEqual(reordered.mutations(), []);

    const drifted = reversedKeys(desired);
    drifted.strict_transport_security.preload = !desired.strict_transport_security.preload;
    const api = settingsHolding(drifted);
    await ensureSettings(handlerContext(config, api));
    assert.strictEqual(api.mutations().length, 1);
    assert.deepStrictEqual(api.call('PATCH', '/zones/zone-1/settings/security_header').body, { value: desired });
  });

  test('zone-settings: dry-run lists the plan, patches nothing', async () => {
    const ensureSettings = require('../../../src/services/edge/ensure/zone-settings.js');
    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/settings': [
          { id: 'ssl', value: 'off', editable: true },
          { id: 'speed_brain', value: 'on', editable: true },
          { id: 'fonts', value: 'on', editable: true },
        ],
      },
    });

    const context = handlerContext(brandConfig(), api, { options: { dryRun: true } });
    await ensureSettings(context);

    const [planned, ...others] = wordsOf(context, 'planned');
    assert.deepStrictEqual(others, []);
    assert.match(planned, /\bssl\b/);
    assert.deepStrictEqual(api.mutations(), []);
  });

  // ─── Rulesets ────────────────────────────────────────────────────────────────
  test('cache-rules: missing entrypoint ruleset is created via POST', async () => {
    const ensureCacheRules = require('../../../src/services/edge/ensure/cache-rules.js');
    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/rulesets/phases/http_request_cache_settings/entrypoint': missingRuleset,
        'POST /zones/zone-1/rulesets': {},
      },
    });
    const context = handlerContext(brandConfig(), api);

    await ensureCacheRules(context);

    assert.deepStrictEqual(ended(context), ['made']);
    const post = api.call('POST', '/zones/zone-1/rulesets');
    assert.strictEqual(post.body.phase, 'http_request_cache_settings');
    assert.strictEqual(post.body.rules.length, DEFAULTS.edge.providers.cloudflare.cacheRules.length);
  });

  // the built site's every asset is content-hashed under /assets, so it is
  // cacheable forever — HTML is the one thing that must not be, or a deploy stays
  // invisible to a returning visitor for as long as the browser holds it.
  test('cache-rules: the framework defaults cache built assets for a year and keep HTML short', () => {
    const rules = DEFAULTS.edge.providers.cloudflare.cacheRules;
    const assets = rules.find((rule) => rule.name === 'Assets: Cache for 1 Year');
    const html = rules.find((rule) => rule.name === 'HTML: Short Browser Cache');

    assert.strictEqual(assets.edgeTtl, 31536000);
    assert.strictEqual(assets.browserTtl, 31536000);
    assert.ok(assets.expression.includes('wildcard r"/assets/*"'));

    assert.ok(html, 'the defaults carry an HTML rule');
    assert.strictEqual(html.browserTtl, 60);
    assert.strictEqual(html.edgeTtl, 7200);
    // Never the asset rule's paths — one path, one cache lifetime
    assert.ok(html.expression.includes('not starts_with(http.request.uri.path, "/assets/")'));
  });

  // Every loader of /build.js carries the build stamp, so the file caches like a
  // hashed asset: an exact-path clause on the year rule, beside the two it had.
  test('cache-rules: the year-long assets rule also matches /build.js', () => {
    const assets = DEFAULTS.edge.providers.cloudflare.cacheRules.find((rule) => rule.name === 'Assets: Cache for 1 Year');

    assert.ok(assets.expression.includes('(http.request.uri.path eq "/build.js")'));
    assert.ok(assets.expression.includes('(http.request.uri.path wildcard r"/assets/*")'));
    assert.ok(assets.expression.includes('(http.request.uri.path eq "/__/auth/iframe.js")'));
  });

  test('cache-rules: a zone holding the old assets expression is updated to the new one in one PUT', async () => {
    const ensureCacheRules = require('../../../src/services/edge/ensure/cache-rules.js');
    const OLD_ASSETS_EXPRESSION = '(http.request.uri.path wildcard r"/assets/*") or (http.request.uri.path eq "/__/auth/iframe.js")';
    const config = brandConfig();
    const rules = config.edge.providers.cloudflare.cacheRules;
    const assets = rules.find((rule) => rule.name === 'Assets: Cache for 1 Year');

    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/rulesets/phases/http_request_cache_settings/entrypoint': {
          id: 'rs-cache', kind: 'zone', phase: 'http_request_cache_settings', name: 'Cache Rules', description: 'managed',
          rules: rules.map((rule, i) => ({
            id: `cr${i + 1}`,
            description: rule.name,
            expression: rule === assets ? OLD_ASSETS_EXPRESSION : rule.expression,
            enabled: rule.enabled,
            action: 'set_cache_settings',
            action_parameters: {
              cache: true,
              edge_ttl: { mode: 'override_origin', default: rule.edgeTtl },
              browser_ttl: { mode: 'override_origin', default: rule.browserTtl },
            },
          })),
        },
        'PUT /zones/zone-1/rulesets/rs-cache': {},
      },
    });

    await ensureCacheRules(handlerContext(config, api));

    assert.deepStrictEqual(api.mutations().map((call) => `${call.method} ${call.endpoint}`), ['PUT /zones/zone-1/rulesets/rs-cache']);
    const written = api.mutations()[0].body.rules.find((rule) => rule.description === 'Assets: Cache for 1 Year');
    assert.notStrictEqual(written.expression, OLD_ASSETS_EXPRESSION);
    assert.strictEqual(written.expression, assets.expression);
    assert.ok(written.expression.includes('(http.request.uri.path eq "/build.js")'));
  });

  test('cache-rules: a brand declaring no rules still reconciles the framework defaults', async () => {
    const ensureCacheRules = require('../../../src/services/edge/ensure/cache-rules.js');
    const { config } = loadBrand(makeBrandRoot(`{
  brand: { id: 'fixture-brand', url: 'https://${DOMAIN}' },
}
`));
    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/rulesets/phases/http_request_cache_settings/entrypoint': missingRuleset,
        'POST /zones/zone-1/rulesets': {},
      },
    });

    await ensureCacheRules(handlerContext(config, api));

    const post = api.call('POST', '/zones/zone-1/rulesets');
    assert.deepStrictEqual(post.body.rules.map((rule) => rule.description), ['Assets: Cache for 1 Year', 'HTML: Short Browser Cache']);
    assert.strictEqual(post.body.rules[0].action_parameters.browser_ttl.default, 31536000);
    assert.strictEqual(post.body.rules[1].action_parameters.browser_ttl.default, 60);
  });

  // Cache rules are ZONE-scoped, and the zone serves the api host too
  // (api.<domain>, whose Firebase rewrites answer extensionless user-scoped GETs
  // like /authorize and /omega/user/connections). An unguarded HTML rule would make
  // those edge-cacheable, so the rule names the hosts it is FOR.
  test('cache-rules: the HTML rule never matches the api or emailurl hosts', () => {
    const rules = DEFAULTS.edge.providers.cloudflare.cacheRules;
    const html = rules.find((rule) => rule.name === 'HTML: Short Browser Cache');
    const assets = rules.find((rule) => rule.name === 'Assets: Cache for 1 Year');

    assert.ok(html.expression.includes('not starts_with(http.host, "api.")'));
    // The other proxied non-site host: the SendGrid link-tracking CNAME, whose
    // extensionless click/open URLs must reach SendGrid every time.
    assert.ok(html.expression.includes('not starts_with(http.host, "emailurl.")'));
    // Every site host on the zone still matches: apex, www, and a subdomain
    // project served under the parent zone — so the guard is the api PREFIX,
    // never an equality on one host.
    assert.ok(!html.expression.includes('http.host eq'));
    // The assets rule stays host-agnostic: both its paths are static files
    assert.ok(!assets.expression.includes('http.host'));
  });

  test("cache-rules: a brand's own cacheRules replace the defaults entirely", () => {
    const { config } = loadBrand(makeBrandRoot(`{
  brand: { id: 'fixture-brand', url: 'https://${DOMAIN}' },
  edge: { providers: { cloudflare: { cacheRules: [{ name: 'Only Mine', expression: 'true', edgeTtl: 60, browserTtl: 60 }] } } },
}
`));

    assert.deepStrictEqual(config.edge.providers.cloudflare.cacheRules.map((rule) => rule.name), ['Only Mine']);
  });

  // 0 is a real TTL, not "unset": `browserTtl: 0` is a brand saying "hold nothing
  // in the browser", which a `||` default would silently replace. The manager
  // sends the TTLs the brand declared and lets Cloudflare judge them.
  test('cache-rules: a declared TTL of 0 is honored, never replaced by the default', async () => {
    const ensureCacheRules = require('../../../src/services/edge/ensure/cache-rules.js');
    const { config } = loadBrand(makeBrandRoot(`{
  brand: { id: 'fixture-brand', url: 'https://${DOMAIN}' },
  edge: { providers: { cloudflare: { cacheRules: [
    { name: 'HTML: No Browser Cache', expression: 'true', edgeTtl: 7200, browserTtl: 0 },
    { name: 'API: No Cache At All', expression: 'starts_with(http.host, "api.")', edgeTtl: 0, browserTtl: 0 },
  ] } } },
}
`));
    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/rulesets/phases/http_request_cache_settings/entrypoint': missingRuleset,
        'POST /zones/zone-1/rulesets': {},
      },
    });

    await ensureCacheRules(handlerContext(config, api));

    const post = api.call('POST', '/zones/zone-1/rulesets');
    assert.strictEqual(post.body.rules[0].action_parameters.browser_ttl.default, 0);
    assert.strictEqual(post.body.rules[0].action_parameters.edge_ttl.default, 7200);
    assert.strictEqual(post.body.rules[1].action_parameters.browser_ttl.default, 0);
    assert.strictEqual(post.body.rules[1].action_parameters.edge_ttl.default, 0);
  });

  test('managed-transforms: enables only the drifted transform', async () => {
    const ensureTransforms = require('../../../src/services/edge/ensure/rules-managed-transforms.js');
    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/managed_headers': {
          managed_request_headers: [{ id: 'add_visitor_location_headers', enabled: false }],
          managed_response_headers: [{ id: 'remove_x-powered-by_header', enabled: true }],
        },
        'PATCH /zones/zone-1/managed_headers': {},
      },
    });

    const context = handlerContext(brandConfig(), api);
    await ensureTransforms(context);

    assert.deepStrictEqual(ended(context), ['made']);
    const patch = api.call('PATCH', '/zones/zone-1/managed_headers');
    const visitor = patch.body.managed_request_headers.find((h) => h.id === 'add_visitor_location_headers');
    assert.strictEqual(visitor.enabled, true);
  });

  // ─── Email routing ───────────────────────────────────────────────────────────
  test('email-routing: provider other than cloudflare makes no API calls', async () => {
    const ensureEmailRouting = require('../../../src/services/edge/ensure/email-routing.js');
    const config = brandConfig();
    config.domain.email.providers = { squarespace: {} };

    const api = fakeApi();
    await ensureEmailRouting(handlerContext(config, api));

    assert.strictEqual(api.calls.length, 0);
  });

  test('email-routing: converged catch-all + rules are a no-op', async () => {
    const ensureEmailRouting = require('../../../src/services/edge/ensure/email-routing.js');
    const config = brandConfig();
    config.domain.email.providers = { cloudflare: {} };
    config.domain.email.forwarding = [
      { from: '*', to: 'inbox@corp.test' },
      { from: 'support', to: 'help@corp.test' },
    ];

    const api = fakeApi({
      responses: {
        ...mailRouting({ enabled: true }),
        'GET /zones/zone-1/email/routing/rules': [{
          tag: 't1', enabled: true,
          matchers: [{ type: 'literal', field: 'to', value: `support@${DOMAIN}` }],
          actions: [{ type: 'forward', value: ['help@corp.test'] }],
        }],
        'GET /zones/zone-1/email/routing/rules/catch_all': {
          enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['inbox@corp.test'] }],
        },
      },
    });

    await ensureEmailRouting(handlerContext(config, api));

    assert.deepStrictEqual(api.mutations(), []);
  });

  test('email-routing: a rule to an inbox nobody confirmed is a warning that says so and gets the mail sent, and the other rule is written', async () => {
    const config = brandConfig();
    config.domain.email.providers = { cloudflare: {} };
    config.domain.email.forwarding = [{ from: 'support', to: 'new@corp.test' }, { from: 'sales', to: 'desk@corp.test' }];
    const rules = '/zones/zone-1/email/routing/rules';

    const api = fakeApi({
      zones: [ZONE],
      responses: {
        ...mailRouting({ enabled: true }),
        [`GET ${rules}`]: [],
        [`POST ${rules}`]: {},
        'GET /zones/zone-1': { account: { id: 'acct-1' } },
        'POST /accounts/acct-1/email/routing/addresses': {},
        [`GET ${rules}/catch_all`]: { enabled: false },
      },
      refuse: ({ endpoint, body }) => { if (endpoint === rules && body.actions[0].value.includes('new@corp.test')) unconfirmedInbox(); },
    });

    const result = await runOnly('email-routing', config, api);

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['email-routing']);
    const [waiting, ...others] = result.changes.filter(({ status }) => status === 'waiting');
    assert.deepStrictEqual(others, []);
    assert.match(waiting.reason, /confirm|verif/i);
    assert.match(`${waiting.what} ${waiting.reason}`, /new@corp\.test/);
    assert.ok(api.call('POST', '/accounts/acct-1/email/routing/addresses'), 'Cloudflare was asked to send its mail');
    const sent = api.mutations().filter(({ endpoint }) => endpoint === rules).map(({ body }) => body.actions[0].value[0]);
    assert.ok(sent.includes('desk@corp.test'), sent.join(', '));
  });

  // ─── Speed ───────────────────────────────────────────────────────────────────
  test('speed-scheduled-tests: inactive zone (nameservers pending) is skipped, not failed', async () => {
    const ensureSpeed = require('../../../src/services/edge/ensure/speed-scheduled-tests.js');
    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/speed_api/pages': () => {
          throw new Error('Cloudflare API Error: [{"code":401,"message":"speed.errors.zone_not_active"}]');
        },
      },
    });

    const result = await ensureSpeed(handlerContext(brandConfig(), api));
    assert.strictEqual(result.status, 'skipped');
  });

  test('zone: pending zone with a manual registrar opens its nameserver page and polls until active', async (t) => {
    const ensureZone = require('../../../src/services/edge/ensure/zone.js');
    const api = fakeApi({
      zones: [{ id: 'zone-p', name: DOMAIN, status: 'pending', name_servers: ['a.ns.cloudflare.com'] }],
      responses: {
        'GET /accounts': [{ id: 'acct-1' }],
        // The poll's first re-read already sees the activated zone
        'GET /zones/zone-p': { id: 'zone-p', name: DOMAIN, status: 'active' },
      },
    });
    const config = brandConfig();
    config.domain.providers = { squarespace: {} };
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const run = ensureZone(handlerContext(config, api));
      await tty.answer('Press Enter to open the squarespace nameserver settings', '\r');
      const result = await run;

      assert.strictEqual(result.state.zoneId, 'zone-p');
      assert.strictEqual(result.output.zone.status, 'active');
      assert.deepStrictEqual(opened, [`https://account.squarespace.com/domains/managed/${DOMAIN}/dns/domain-nameservers`]);
    } finally {
      tty.close();
    }
  });

  test('zone: pending zone with an API registrar defers to the domain service even interactively', async (t) => {
    const ensureZone = require('../../../src/services/edge/ensure/zone.js');
    // No GET /zones/zone-p responder — a poll attempt would fail loudly
    const api = fakeApi({
      zones: [{ id: 'zone-p', name: DOMAIN, status: 'pending', name_servers: ['a.ns.cloudflare.com'] }],
      responses: { 'GET /accounts': [{ id: 'acct-1' }] },
    });
    const config = brandConfig();
    config.domain.providers = { namecheap: {} };
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const result = await ensureZone(handlerContext(config, api));

      assert.strictEqual(result.output.zone.status, 'pending');
      assert.deepStrictEqual(opened, []);
    } finally {
      tty.close();
    }
  });

  test('email-routing: interactive run opens the dashboard and retries the write once verified', async (t) => {
    const config = brandConfig();
    config.domain.email.providers = { cloudflare: {} };
    config.domain.email.forwarding = [{ from: 'support', to: 'new@corp.test' }];

    let attempts = 0;
    const api = fakeApi({
      zones: [ZONE],
      responses: {
        ...mailRouting({ enabled: true }),
        'GET /zones/zone-1/email/routing/rules': [],
        'POST /zones/zone-1/email/routing/rules': () => {
          attempts++;
          if (attempts === 1) unconfirmedInbox();
          return {};
        },
        'GET /zones/zone-1': { account: { id: 'acct-1' } },
        'POST /accounts/acct-1/email/routing/addresses': {},
        'GET /zones/zone-1/email/routing/rules/catch_all': { enabled: false },
      },
    });
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const run = runOnly('email-routing', config, api);
      await tty.answer('Press Enter to open the Email Routing page', '\r');
      const result = await run;

      assert.strictEqual(result.status, 'success', 'the rule was made, so nothing waits');
      assert.ok(ended(result).includes('made'));
      assert.deepStrictEqual(opened, ['https://dash.cloudflare.com/?to=/:account/email-service/routing']);
      const asked = api.mutations().filter(({ endpoint }) => endpoint === '/accounts/acct-1/email/routing/addresses');
      assert.deepStrictEqual(asked.map(({ body }) => body.email), ['new@corp.test'], 'the inbox is asked once');
      assert.strictEqual(attempts, 2); // initial write + the poll's retry after verification
    } finally {
      tty.close();
    }
  });

  test('email-routing: an inbox Cloudflare refuses to ask is waited for by nobody, in a terminal too', async (t) => {
    const config = brandConfig();
    config.domain.email.providers = { cloudflare: {} };
    config.domain.email.forwarding = [{ from: 'support', to: 'new@corp.test' }];
    const rules = '/zones/zone-1/email/routing/rules';
    const inboxes = '/accounts/acct-1/email/routing/addresses';

    const api = fakeApi({
      zones: [ZONE],
      responses: {
        ...mailRouting({ enabled: true }),
        [`GET ${rules}`]: [],
        'GET /zones/zone-1': { account: { id: 'acct-1' } },
        [`GET ${rules}/catch_all`]: { enabled: false },
      },
      refuse: ({ method, endpoint }) => {
        if (method === 'POST' && endpoint === rules) unconfirmedInbox();
        if (endpoint === inboxes) forbidden();
      },
    });
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const result = await runOnly('email-routing', config, api);

      assertRefusedAlone(result, 'email-routing', /Authentication error/);
      assert.match(wordsOf(result, 'failed').join(), /new@corp\.test/);
      assert.deepStrictEqual(opened, []);
    } finally {
      tty.close();
    }
  });

  // the flip belongs to THIS walk. SendGrid validates the branded link a
  // few minutes after the CNAME lands, so an interactive run waits for that
  // answer and proxies the record in the same pass; skipping keeps it grey.
  test('dns-records: the run waits for SendGrid\'s validation and proxies emailurl in the SAME walk', async () => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');
    const config = brandConfig();

    let reads = 0;
    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/dns_records': [],
        'POST /zones/zone-1/dns_records': { id: 'new' },
      },
    });

    const tty = openTtyPrompt();
    try {
      const run = ensureDns(handlerContext(config, api, {
        sendgridApi: fakeSendgrid({
          links: () => {
            reads += 1;
            return [{ domain: DOMAIN, subdomain: 'emailurl', valid: reads >= 3 }];
          },
        }),
      }));

      await tty.answer('(enter)=check now, (s)=skip', '\r');
      const result = await run;

      const created = api.calls.find((c) => c.method === 'POST' && c.body.name === `emailurl.${DOMAIN}`);
      assert.strictEqual(created.body.proxied, true, 'validation landed mid-run — the record is written proxied, not on a rerun');
      assert.notStrictEqual(result?.status, 'warned', 'nothing is owed to a second run');
      assert.ok(reads >= 3, 'SendGrid was re-asked on a later tick');
    } finally {
      tty.close();
    }
  });

  test('dns-records: skipping the branded-link wait warns with the reason the summary prints', async () => {
    const ensureDns = require('../../../src/services/edge/ensure/dns-records.js');
    const config = brandConfig();

    const api = fakeApi({
      responses: {
        'GET /zones/zone-1/dns_records': [],
        'POST /zones/zone-1/dns_records': { id: 'new' },
      },
    });

    const tty = openTtyPrompt();
    try {
      const run = ensureDns(handlerContext(config, api, {
        sendgridApi: fakeSendgrid({ links: [{ domain: DOMAIN, subdomain: 'emailurl', valid: false }] }),
      }));

      await tty.answer('(enter)=check now, (s)=skip', 's');
      const result = await run;

      const created = api.calls.find((c) => c.method === 'POST' && c.body.name === `emailurl.${DOMAIN}`);
      assert.strictEqual(created.body.proxied, false, 'still unvalidated — a proxied record would answer with Cloudflare IPs');
      assert.strictEqual(result.status, 'warned');
      assert.match(result.reason, /has not validated the branded link/);
    } finally {
      tty.close();
    }
  });

  // ─── The api proxy worker ────────────────────────────────────────────────────
  // The worker proxies /omega to the brand's functions and nothing else: a legacy
  // client's /backend-manager path reaches the origin like any other. `fetch` is the one global the worker calls, so the
  // test records what it was handed instead of reaching the network.
  test('api proxy worker: /omega proxies to the functions, a legacy client\'s /backend-manager path passes through', async (t) => {
    const { default: worker } = await import('../../../src/services/edge/workers/omega-api-proxy.js');
    const seen = [];
    t.mock.method(globalThis, 'fetch', async (target) => {
      seen.push(typeof target === 'string' ? target : target.url);
      return 'response';
    });

    // The two bindings the edge service puts on the worker: the brand's and FUNCTIONS_REGION
    const env = { FIREBASE_PROJECT_ID: 'fixture-project', FUNCTIONS_REGION: 'us-central1' };
    await worker.fetch(new Request('https://api.fixture-brand.test/omega/user/activity?x=1'), env);
    await worker.fetch(new Request('https://api.fixture-brand.test/backend-manager/user/activity'), env);

    assert.deepStrictEqual(seen, [
      'https://us-central1-fixture-project.cloudfunctions.net/omega_api/user/activity?x=1',
      'https://api.fixture-brand.test/backend-manager/user/activity',
    ]);
  });
});
