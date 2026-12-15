/**
 * The edge service's five rule steps (cache, redirect, configuration,
 * response headers, security) and its email routing, driven directly against
 * the recording fake: a rule omega writes carries `ref: 'omega: <name>'`, and
 * only such a rule goes once config stops naming it. A rule made by hand stays
 * as it is, a configured rule omega never marked is taken over once, and an
 * owned rule that already matches config writes nothing.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/devkit/test');

const { loadBrand } = require('../../../src/lib/brand.js');
const { makeBrandRoot } = require('../../lib/config-fixture.js');
const { DOMAIN, brandConfig, fakeApi, handlerContext } = require('../../lib/edge-fixture.js');

// Tests must never see a real token from the shell environment
applyEnv({ CLOUDFLARE_TOKEN: undefined });

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** The outside identifier omega puts on each rule it writes. */
const ref = (name) => `omega: ${name}`;
const entrypoint = (phase) => `/zones/zone-1/rulesets/phases/${phase}/entrypoint`;

// The DashQR case: the destination is computed from the request path
const QR_RULE = {
  name: 'Redirect: QR short code',
  expression: '(starts_with(http.request.uri.path, "/c/"))',
  statusCode: 301,
  preserveQueryString: false,
  targetUrl: { expression: 'concat("https://", http.host, "/code?id=", substring(http.request.uri.path, 3))' },
  enabled: true,
};

/** One row per rule step: its phase, the config list it reads, and one rule for that list. */
const STEPS = [
  {
    step: 'cache-rules',
    phase: 'http_request_cache_settings',
    action: 'set_cache_settings',
    configure: (cloudflare, rule) => { cloudflare.cacheRules = [rule]; },
    rule: { name: 'Fixture: Fonts', expression: '(http.request.uri.path wildcard r"/fonts/*")', edgeTtl: 600, browserTtl: 600, enabled: true },
  },
  {
    step: 'rules-redirect',
    phase: 'http_request_dynamic_redirect',
    action: 'redirect',
    configure: (cloudflare, rule) => { cloudflare.rules.redirect = [rule]; },
    rule: QR_RULE,
  },
  {
    step: 'rules-configuration',
    phase: 'http_config_settings',
    action: 'set_config',
    configure: (cloudflare, rule) => { cloudflare.rules.configuration = [rule]; },
    rule: { name: 'Fixture: Strict TLS', expression: `(http.host eq "secure.${DOMAIN}")`, settings: { ssl: 'strict' }, enabled: true },
  },
  {
    step: 'rules-response-headers',
    phase: 'http_response_headers_transform',
    action: 'rewrite',
    configure: (cloudflare, rule) => { cloudflare.rules.responseHeaders = [rule]; },
    rule: { name: 'Fixture: Frame guard', expression: 'true', headers: { 'X-Frame-Options': 'SAMEORIGIN' }, enabled: true },
  },
  {
    step: 'rules-security',
    phase: 'http_request_firewall_custom',
    action: 'skip',
    // The security step reads the managed phase beside its own
    reads: { [`GET ${entrypoint('http_request_firewall_managed')}`]: { id: 'rs-managed', rules: [] } },
    configure: (cloudflare, rule) => { cloudflare.rules.security = [rule]; },
    rule: {
      name: 'Fixture: Skip health checks', action: 'skip', expression: '(http.request.uri.path eq "/health")',
      skipProducts: ['waf'], skipPhases: ['http_ratelimit'], skipRuleset: 'current', logging: true, enabled: true,
    },
  },
];

/** A rule somebody made in the dashboard: a name config never gives, and no reference. */
const handMade = (row) => ({
  id: 'hand-1', description: 'Office: Block the old VPN range', expression: '(ip.src in {192.0.2.0/24})',
  action: row.action, action_parameters: {}, enabled: true,
});

/** A rule an earlier run wrote, under a name config has since dropped. */
const ownedRetired = (row) => ({
  id: 'owned-1', description: 'Fixture: Retired', ref: ref('Fixture: Retired'), expression: 'false',
  action: row.action, action_parameters: {}, enabled: true,
});

/**
 * One run of the row's step over a zone whose ruleset holds `live`, with the
 * row's one rule as the whole config list. Answers every write and the rules
 * the last one sent.
 */
async function runStep(row, live) {
  const config = brandConfig();
  row.configure(config.edge.providers.cloudflare, structuredClone(row.rule));
  const rulesetId = `rs-${row.step}`;
  const api = fakeApi({
    responses: {
      [`GET ${entrypoint(row.phase)}`]: { id: rulesetId, kind: 'zone', phase: row.phase, name: row.step, rules: structuredClone(live) },
      ...row.reads,
      [`PUT /zones/zone-1/rulesets/${rulesetId}`]: {},
    },
  });
  const ensure = require(`../../../src/services/edge/ensure/${row.step}.js`);

  await ensure(handlerContext(config, api, { brandId: 'fixture-brand' }));

  const writes = api.mutations();
  return { writes, written: writes.length > 0 ? writes.at(-1).body.rules : null };
}

/** What Cloudflare answers on the next read: each written rule under an id of its own. */
const asRead = (rules) => rules.map((rule, i) => ({ ...rule, id: `cf-${i}`, version: '1', last_updated: '2026-12-01T00:00:00Z' }));

// ─── Email routing ───────────────────────────────────────────────────────────

const ROUTING = '/zones/zone-1/email/routing';

/** A forwarding rule as Cloudflare lists it. */
const forwardRule = (tag, name, from, to) => ({
  tag, name, enabled: true,
  matchers: [{ type: 'literal', field: 'to', value: `${from}@${DOMAIN}` }],
  actions: [{ type: 'forward', value: [to] }],
});

/** The rule omega writes for `support` and the inbox config sends it to. */
const OMEGA_SUPPORT = forwardRule('t-support', `Forward support@${DOMAIN}`, 'support', 'help@corp.test');

/**
 * The email-routing step over a zone holding `rules` and `catchAll`, with
 * config forwarding `support` alone. Answers the api and the rules the zone
 * holds once every write has landed.
 */
async function runRouting({ rules, catchAll = { enabled: false } }) {
  const config = brandConfig();
  config.domain.email.providers = { cloudflare: {} };
  config.domain.email.forwarding = [{ from: 'support', to: 'help@corp.test' }];

  const responses = {
    [`GET ${ROUTING}`]: { enabled: true },
    [`GET ${ROUTING}/rules`]: structuredClone(rules),
    [`GET ${ROUTING}/rules/catch_all`]: structuredClone(catchAll),
    [`POST ${ROUTING}/rules`]: {},
    [`PUT ${ROUTING}/rules/catch_all`]: {},
  };
  for (const rule of rules) {
    responses[`PUT ${ROUTING}/rules/${rule.tag}`] = {};
    responses[`DELETE ${ROUTING}/rules/${rule.tag}`] = {};
  }
  const api = fakeApi({ responses });
  const ensureEmailRouting = require('../../../src/services/edge/ensure/email-routing.js');

  await ensureEmailRouting(handlerContext(config, api, { brandId: 'fixture-brand' }));

  return { api, zone: replayRouting(rules, api.mutations()) };
}

/** The zone's rules after `writes`: a POST adds, a PUT on a tag replaces, a DELETE removes. */
function replayRouting(rules, writes) {
  let zone = structuredClone(rules);
  for (const write of writes) {
    const tag = write.endpoint.slice(`${ROUTING}/rules/`.length);
    if (write.endpoint === `${ROUTING}/rules` && write.method === 'POST') {
      zone.push(write.body);
    } else if (tag && tag !== 'catch_all' && write.method === 'PUT') {
      zone = zone.map((rule) => (rule.tag === tag ? { tag, ...write.body } : rule));
    } else if (tag && write.method === 'DELETE') {
      zone = zone.filter((rule) => rule.tag !== tag);
    }
  }
  return zone;
}

/** The inboxes the zone forwards `from@<domain>` to. */
const destinations = (zone, from) => zone
  .filter((rule) => rule.matchers[0].value === `${from}@${DOMAIN}`)
  .flatMap((rule) => rule.actions[0].value);

describe('edge-rules', () => {
  // ─── The five rule steps ─────────────────────────────────────────────────────
  for (const row of STEPS) {
    test(`${row.step}: a rule config does not name and omega never marked is written back unchanged`, async () => {
      const { written } = await runStep(row, [handMade(row)]);

      assert.ok(written, 'the configured rule was missing, so the step wrote the list');
      assert.deepStrictEqual(written.find((rule) => rule.id === 'hand-1'), handMade(row));
    });

    test(`${row.step}: an owned rule config no longer names is left out of the list written back`, async () => {
      const { written } = await runStep(row, [ownedRetired(row)]);

      assert.ok(written, 'the step wrote the list');
      assert.strictEqual(written.some((rule) => rule.description === 'Fixture: Retired'), false);
    });

    test(`${row.step}: a configured rule with no omega reference is taken over once`, async () => {
      const unmarked = {
        id: 'cf-old', version: '4', last_updated: '2026-11-02T10:00:00Z',
        description: row.rule.name, expression: row.rule.expression, action: row.action, action_parameters: {}, enabled: true,
      };

      const first = await runStep(row, [unmarked]);

      assert.strictEqual(first.writes.length, 1);
      const mine = first.written.filter((rule) => rule.description === row.rule.name);
      assert.strictEqual(mine.length, 1, 'one rule under the configured name');
      assert.strictEqual(mine[0].ref, ref(row.rule.name));
      // Cloudflare treats a changed ref as a new rule, so nothing of the old one rides along
      assert.deepStrictEqual(['id', 'version', 'last_updated'].filter((key) => key in mine[0]), []);

      const second = await runStep(row, asRead(first.written));
      assert.deepStrictEqual(second.writes, [], 'the marked rule already matches config');
    });
  }

  test('rules-response-headers: a hand-made rule beside configured ones that match writes nothing', async () => {
    const row = STEPS.find((entry) => entry.step === 'rules-response-headers');
    const first = await runStep(row, [handMade(row)]);
    assert.ok(first.written, 'the first run wrote the configured rule');
    const owned = first.written.filter((rule) => rule.ref?.startsWith('omega: '));

    const second = await runStep(row, [handMade(row), ...asRead(owned)]);

    assert.deepStrictEqual(second.writes, []);
  });

  // ─── Cache rules ─────────────────────────────────────────────────────────────
  test('cache-rules: an owned rule with a stale TTL is updated in one PUT', async () => {
    const ensureCacheRules = require('../../../src/services/edge/ensure/cache-rules.js');
    const config = brandConfig();
    const cache = config.edge.providers.cloudflare.cacheRules[0];

    const api = fakeApi({
      responses: {
        [`GET ${entrypoint('http_request_cache_settings')}`]: {
          id: 'rs-cache', kind: 'zone', phase: 'http_request_cache_settings', name: 'Cache Rules', description: 'managed',
          rules: [{
            id: 'cr1', description: cache.name, ref: ref(cache.name), expression: cache.expression, enabled: true,
            action: 'set_cache_settings',
            action_parameters: { cache: true, edge_ttl: { mode: 'override_origin', default: 100 }, browser_ttl: { mode: 'override_origin', default: 100 } },
          }],
        },
        'PUT /zones/zone-1/rulesets/rs-cache': {},
      },
    });

    const result = await ensureCacheRules(handlerContext(config, api));

    assert.strictEqual(result.output.cacheRules.updated, true);
    assert.strictEqual(api.mutations().length, 1);
    const put = api.call('PUT', '/zones/zone-1/rulesets/rs-cache');
    assert.strictEqual(put.body.rules.length, config.edge.providers.cloudflare.cacheRules.length);
    assert.strictEqual(put.body.rules.find((rule) => rule.description === cache.name).action_parameters.edge_ttl.default, cache.edgeTtl);
  });

  // A rule already at 0 on the zone is converged: the diff must not see a
  // difference the `||` default invented and PUT a needless update every run.
  test('cache-rules: an owned rule already at a 0 TTL needs no update', async () => {
    const ensureCacheRules = require('../../../src/services/edge/ensure/cache-rules.js');
    const { config } = loadBrand(makeBrandRoot(`{
  brand: { id: 'fixture-brand', url: 'https://${DOMAIN}' },
  edge: { providers: { cloudflare: { cacheRules: [
    { name: 'HTML: No Browser Cache', expression: 'true', edgeTtl: 7200, browserTtl: 0 },
  ] } } },
}
`));
    const api = fakeApi({
      responses: {
        [`GET ${entrypoint('http_request_cache_settings')}`]: {
          id: 'rs-cache', kind: 'zone', phase: 'http_request_cache_settings', name: 'Cache Rules', description: 'managed',
          rules: [{
            id: 'cr1', description: 'HTML: No Browser Cache', ref: ref('HTML: No Browser Cache'), expression: 'true', enabled: true,
            action: 'set_cache_settings',
            action_parameters: {
              cache: true,
              edge_ttl: { mode: 'override_origin', default: 7200 },
              browser_ttl: { mode: 'override_origin', default: 0 },
            },
          }],
        },
      },
    });

    const result = await ensureCacheRules(handlerContext(config, api));

    assert.strictEqual(result, undefined);
    assert.deepStrictEqual(api.mutations(), []);
  });

  // ─── Redirect rules ──────────────────────────────────────────────────────────
  /** An owned redirect rule as the zone holds it once a run wrote `rule`. */
  const redirectOnZone = (rule, id) => ({
    id, description: rule.name, ref: ref(rule.name), expression: rule.expression, enabled: rule.enabled,
    action: 'redirect',
    action_parameters: {
      from_value: { status_code: rule.statusCode, preserve_query_string: rule.preserveQueryString, target_url: rule.targetUrl },
    },
  });

  test('rules-redirect: a templated redirect is created with its computed target intact', async () => {
    const ensureRedirect = require('../../../src/services/edge/ensure/rules-redirect.js');
    const config = brandConfig();
    const trailing = config.edge.providers.cloudflare.rules.redirect[0];
    config.edge.providers.cloudflare.rules.redirect.push(QR_RULE);

    const api = fakeApi({
      responses: {
        [`GET ${entrypoint('http_request_dynamic_redirect')}`]: {
          id: 'rs-redirect', kind: 'zone', phase: 'http_request_dynamic_redirect', name: 'Redirect Rules',
          rules: [redirectOnZone(trailing, 'rr1')],
        },
        'PUT /zones/zone-1/rulesets/rs-redirect': {},
      },
    });

    const result = await ensureRedirect(handlerContext(config, api));

    assert.strictEqual(result.output.redirect.updated, true);
    const put = api.call('PUT', '/zones/zone-1/rulesets/rs-redirect');
    assert.strictEqual(put.body.rules.length, 2, 'the converged rule survives beside the new one');

    const qr = put.body.rules.find((rule) => rule.description === QR_RULE.name);
    assert.strictEqual(qr.action, 'redirect');
    assert.strictEqual(qr.expression, QR_RULE.expression, 'the match is the edge filter expression, verbatim');
    assert.deepStrictEqual(qr.action_parameters.from_value, {
      status_code: 301,
      // The target carries its own `?id=`, so an inbound querystring must NOT be appended
      preserve_query_string: false,
      target_url: QR_RULE.targetUrl,
    });
  });

  test('rules-redirect: converged owned rules mutate nothing, and a dry run plans instead of writing', async () => {
    const ensureRedirect = require('../../../src/services/edge/ensure/rules-redirect.js');
    const config = brandConfig();
    config.edge.providers.cloudflare.rules.redirect.push(QR_RULE);

    const responses = {
      [`GET ${entrypoint('http_request_dynamic_redirect')}`]: {
        id: 'rs-redirect', kind: 'zone', phase: 'http_request_dynamic_redirect', name: 'Redirect Rules',
        rules: config.edge.providers.cloudflare.rules.redirect.map((rule, index) => redirectOnZone(rule, `rr${index + 1}`)),
      },
    };

    const converged = fakeApi({ responses });
    await ensureRedirect(handlerContext(config, converged));
    assert.deepStrictEqual(converged.mutations(), [], 'a converged ruleset is a zero-mutation read');

    // Drift the live status code so the dry run has something to plan
    const drifted = fakeApi({ responses: structuredClone(responses) });
    drifted.responses[`GET ${entrypoint('http_request_dynamic_redirect')}`]
      .rules[1].action_parameters.from_value.status_code = 302;

    const result = await ensureRedirect(handlerContext(config, drifted, { options: { dryRun: true } }));

    assert.strictEqual(result.output.redirect.planned, 'update');
    assert.deepStrictEqual(drifted.mutations(), [], 'a dry run writes nothing');
  });

  // ─── Email routing ───────────────────────────────────────────────────────────
  test('email-routing: a forwarding rule with a name of its own, for an address config does not list, stays', async () => {
    const sales = forwardRule('t-sales', 'Sales desk', 'sales', 'sales@corp.test');

    const { zone } = await runRouting({ rules: [OMEGA_SUPPORT, sales] });

    assert.deepStrictEqual(zone.find((rule) => rule.tag === 't-sales'), sales);
  });

  test('email-routing: omega\'s rule for an address config dropped is deleted', async () => {
    const billing = forwardRule('t-billing', `Forward billing@${DOMAIN}`, 'billing', 'billing@corp.test');

    const { zone } = await runRouting({ rules: [OMEGA_SUPPORT, billing] });

    assert.deepStrictEqual(destinations(zone, 'billing'), []);
  });

  test('email-routing: a rule for an address config sends elsewhere is replaced', async () => {
    const moved = forwardRule('t-moved', 'Support desk', 'support', 'old-desk@corp.test');

    const { zone } = await runRouting({ rules: [moved] });

    assert.deepStrictEqual(destinations(zone, 'support'), ['help@corp.test']);
  });

  test('email-routing: a catch-all that is on under a name of its own stays on when config has none', async () => {
    const catchAll = {
      tag: 'catch', name: 'Everything to the office', enabled: true,
      matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['office@corp.test'] }],
    };

    const { api } = await runRouting({ rules: [OMEGA_SUPPORT], catchAll });

    assert.deepStrictEqual(api.mutations().filter((call) => call.endpoint.endsWith('/catch_all')), []);
  });
});
