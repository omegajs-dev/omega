/**
 * The edge service's five rule steps (cache, redirect, configuration,
 * response headers, security) and its email routing, driven directly against
 * the recording fake. Inside the brand's own zone config is the whole list: a
 * rule config names is updated in place under its id and in config's order, and
 * any other rule goes, hand-made or nameless, as does every forwarding rule
 * config does not ask for.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, ownEnv, captureConsole, escapeRegex } = require('@omega.js/devkit/test');

const { loadBrand } = require('../../../src/lib/brand.js');
const { makeBrandRoot } = require('../../lib/config-fixture.js');
const {
  DOMAIN, ZONE, ACCOUNT_ID, ROUTING, brandConfig, fakeApi, mailRouting, handlerContext, runOnly, forbidden, missingRuleset, unconfirmedInbox, removedNames,
} = require('../../lib/edge-fixture.js');
const { assertRefusedAlone, ended, operationsOf } = require('../../lib/changes.js');
const { reversedKeys } = require('../../lib/reversed-keys.js');

// Tests must never see a real token from the shell environment
applyEnv({ CLOUDFLARE_TOKEN: undefined });

// ─── Fixtures ────────────────────────────────────────────────────────────────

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

/**
 * One row per rule step: its phase, the permission a token needs for it, one rule for
 * its config list, `configure` setting that list to the given rules, and `unset`
 * removing it.
 */
const STEPS = [
  {
    step: 'cache-rules',
    phase: 'http_request_cache_settings',
    permission: 'Zone > Cache Rules > Edit',
    action: 'set_cache_settings',
    configure: (cloudflare, rules) => { cloudflare.cacheRules = rules; },
    rule: { name: 'Fixture: Fonts', expression: '(http.request.uri.path wildcard r"/fonts/*")', edgeTtl: 600, browserTtl: 600, enabled: true },
  },
  {
    step: 'rules-redirect',
    phase: 'http_request_dynamic_redirect',
    permission: 'Zone > Single Redirect > Edit',
    action: 'redirect',
    configure: (cloudflare, rules) => { cloudflare.rules.redirect = rules; },
    rule: QR_RULE,
  },
  {
    step: 'rules-configuration',
    phase: 'http_config_settings',
    permission: 'Zone > Config Rules > Edit',
    action: 'set_config',
    configure: (cloudflare, rules) => { cloudflare.rules.configuration = rules; },
    unset: (cloudflare) => { delete cloudflare.rules.configuration; },
    rule: { name: 'Fixture: Strict TLS', expression: `(http.host eq "secure.${DOMAIN}")`, settings: { ssl: 'strict' }, enabled: true },
  },
  {
    step: 'rules-response-headers',
    phase: 'http_response_headers_transform',
    permission: 'Zone > Transform Rules > Edit',
    action: 'rewrite',
    configure: (cloudflare, rules) => { cloudflare.rules.responseHeaders = rules; },
    rule: { name: 'Fixture: Frame guard', expression: 'true', headers: { 'X-Frame-Options': 'SAMEORIGIN' }, enabled: true },
  },
  {
    step: 'rules-security',
    phase: 'http_request_firewall_custom',
    permission: 'Zone > Zone WAF > Edit',
    action: 'skip',
    configure: (cloudflare, rules) => { cloudflare.rules.security = rules; },
    rule: {
      name: 'Fixture: Skip health checks', action: 'skip', expression: '(http.request.uri.path eq "/health")',
      skipProducts: ['waf'], skipPhases: ['http_ratelimit'], skipRuleset: 'current', logging: true, enabled: true,
    },
  },
];

const stepNamed = (name) => STEPS.find((row) => row.step === name);

/** A rule somebody made in the dashboard: a name config never gives, and no reference. */
const handMade = (row) => ({
  id: 'hand-1', description: 'Office: Block the old VPN range', expression: '(ip.src in {192.0.2.0/24})',
  action: row.action, action_parameters: {}, enabled: true,
});

/** A rule made with no name at all. */
const nameless = (row) => ({
  id: 'anon-1', expression: '(http.request.uri.path eq "/old")', action: row.action, action_parameters: {}, enabled: true,
});

/**
 * The row's step over a zone whose ruleset holds `live` (`null`: the phase
 * has no ruleset), config's list being the row's one rule unless `configure`
 * sets it otherwise. Answers the api, `run`, which starts the step once, and
 * `serve`, which runs it through the service.
 */
function stepWorld(row, live, { configure = (cloudflare) => row.configure(cloudflare, [structuredClone(row.rule)]), options = {}, refuse } = {}) {
  const config = brandConfig();
  configure(config.edge.providers.cloudflare);
  const rulesetId = `rs-${row.step}`;
  const api = fakeApi({
    zones: [ZONE],
    refuse,
    responses: {
      [`GET ${entrypoint(row.phase)}`]: live === null
        ? missingRuleset
        : { id: rulesetId, kind: 'zone', phase: row.phase, name: row.step, rules: structuredClone(live) },
      [`PUT /zones/zone-1/rulesets/${rulesetId}`]: {},
      [`PUT ${entrypoint(row.phase)}`]: {},
      'POST /zones/zone-1/rulesets': {},
    },
  });
  const ensure = require(`../../../src/services/edge/ensure/${row.step}.js`);

  return {
    api,
    run: () => ensure(handlerContext(config, api, { brandId: 'fixture-brand', options })),
    serve: () => runOnly(row.step, config, api, options),
  };
}

/** One run of the row's step (`stepWorld`), answering every write and the rules the last one sent. */
async function runStep(row, live, world = {}) {
  const { api, run } = stepWorld(row, live, world);

  await run();

  const writes = api.mutations();
  return { writes, written: writes.length > 0 ? writes.at(-1).body.rules : null };
}

/** A second rule under the configured name, Cloudflare's own id on it. */
const twinOf = (rule, changes = {}) => ({ ...structuredClone(rule), id: 'cf-twin', ...changes });

/** What Cloudflare answers on the next read: each written rule under its id, or one of its own. */
const asRead = (rules) => rules.map((rule, i) => ({
  ...rule, id: rule.id ?? `cf-${i}`, version: '1', last_updated: '2026-12-01T00:00:00Z',
}));

/** The zone's rules once a run has written the row's configured rule. */
async function converged(row) {
  const { written } = await runStep(row, []);
  assert.ok(written, `${row.step} created its configured rule`);
  return asRead(written);
}

// ─── Email routing ───────────────────────────────────────────────────────────

/** A forwarding rule as Cloudflare lists it. */
const forwardRule = (tag, name, from, to) => ({
  tag, name, enabled: true,
  matchers: [{ type: 'literal', field: 'to', value: `${from}@${DOMAIN}` }],
  actions: [{ type: 'forward', value: [to] }],
});

/** The rule omega writes for `support` and the inbox config sends it to. */
const OMEGA_SUPPORT = forwardRule('t-support', `Forward support@${DOMAIN}`, 'support', 'help@corp.test');

/** A catch-all that is on, under a name of its own. */
const OFFICE_CATCH_ALL = {
  tag: 'catch', name: 'Everything to the office', enabled: true,
  matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['office@corp.test'] }],
};

/**
 * The email-routing step over a zone holding `rules` and `catchAll`, config
 * forwarding `support` alone unless `forwarding` says otherwise, each write put
 * to `refuse`. `routing` says how the zone's mail routing stands, on by default.
 * Answers the api, `run`, which starts the step once, and `serve`, which runs it
 * through the service.
 */
function routingWorld({
  rules, catchAll = { enabled: false }, forwarding = [{ from: 'support', to: 'help@corp.test' }], routing = { enabled: true }, options = {}, refuse,
}) {
  const config = brandConfig();
  config.domain.email.providers = { cloudflare: {} };
  config.domain.email.forwarding = forwarding;

  const responses = {
    ...mailRouting(routing),
    [`GET ${ROUTING}/rules`]: structuredClone(rules),
    [`GET ${ROUTING}/rules/catch_all`]: structuredClone(catchAll),
    [`POST ${ROUTING}/rules`]: {},
    [`PUT ${ROUTING}/rules/catch_all`]: {},
    // The mail Cloudflare sends an inbox nobody confirmed
    'GET /zones/zone-1': { ...ZONE, account: { id: ACCOUNT_ID } },
    [`POST /accounts/${ACCOUNT_ID}/email/routing/addresses`]: {},
  };
  for (const rule of rules) {
    responses[`PUT ${ROUTING}/rules/${rule.tag}`] = {};
    responses[`DELETE ${ROUTING}/rules/${rule.tag}`] = {};
  }
  const api = fakeApi({ zones: [ZONE], responses, refuse });
  const ensureEmailRouting = require('../../../src/services/edge/ensure/email-routing.js');

  return {
    api,
    run: () => ensureEmailRouting(handlerContext(config, api, { brandId: 'fixture-brand', options })),
    serve: () => runOnly('email-routing', config, api, options),
  };
}

/** One run of the email-routing step (`routingWorld`), answering the api and the rules the zone holds once every write has landed. */
async function runRouting(world) {
  const { api, run } = routingWorld(world);

  await run();

  return { api, zone: replayRouting(world.rules, api.mutations()) };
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

/** The inboxes the zone's rules that are on forward `from@<domain>` to; Cloudflare's `enabled` defaults to on. */
const destinations = (zone, from) => zone
  .filter((rule) => rule.enabled !== false && rule.matchers[0].value === `${from}@${DOMAIN}`)
  .flatMap((rule) => rule.actions[0].value);

/** Each catch-all write's body. */
const catchAllWrites = (api) => api.mutations().filter((call) => call.endpoint === `${ROUTING}/rules/catch_all`).map((call) => call.body);

describe('edge-rules', () => {
  // ─── The five rule steps ─────────────────────────────────────────────────────
  for (const row of STEPS) {
    test(`${row.step}: a rule config does not name, with no reference, is left out of the list written back`, async () => {
      const { written } = await runStep(row, [handMade(row)]);

      assert.ok(written, 'the configured rule was missing, so the step wrote the list');
      assert.strictEqual(written.some((rule) => rule.id === 'hand-1'), false);
    });

    test(`${row.step}: a configured rule that differs is written once under its id with no ref, then stays put`, async () => {
      const drifted = {
        id: 'cf-old', description: row.rule.name, expression: '(http.host eq "drifted.test")',
        action: row.action, action_parameters: {}, enabled: false,
      };

      const first = await runStep(row, [drifted]);

      assert.strictEqual(first.writes.length, 1);
      const mine = first.written.filter((rule) => rule.description === row.rule.name);
      assert.strictEqual(mine.length, 1, 'one rule under the configured name');
      assert.strictEqual(mine[0].id, 'cf-old', 'updated in place');
      assert.strictEqual('ref' in mine[0], false);

      const second = await runStep(row, asRead(first.written));
      assert.deepStrictEqual(second.writes, [], 'the updated rule already matches config');
    });

    test(`${row.step}: a second rule under a configured name that differs from config is dropped, the first kept under its id, then the zone stays put`, async () => {
      const [kept] = await converged(row);
      const twin = twinOf(kept, { expression: '(http.host eq "drifted.test")', enabled: false });

      const first = await runStep(row, [kept, twin]);

      assert.strictEqual(first.writes.length, 1);
      const mine = first.written.filter((rule) => rule.description === row.rule.name);
      assert.deepStrictEqual(mine.map((rule) => rule.id), [kept.id], 'one rule of that name, the first the zone listed');

      const second = await runStep(row, asRead(first.written));
      assert.deepStrictEqual(second.writes, [], 'the kept rule matches config');
    });

    test(`${row.step}: a second rule under a configured name that already matches config is dropped in one write, then the zone stays put`, async () => {
      const [kept] = await converged(row);

      const first = await runStep(row, [kept, twinOf(kept)]);

      assert.strictEqual(first.writes.length, 1);
      assert.deepStrictEqual(first.written.filter((rule) => rule.description === row.rule.name).map((rule) => rule.id), [kept.id]);

      const second = await runStep(row, asRead(first.written));
      assert.deepStrictEqual(second.writes, []);
    });

    test(`${row.step}: a config list naming one rule twice rejects, naming the rule, and writes nothing`, async () => {
      const { api, run } = stepWorld(row, await converged(row), {
        configure: (cloudflare) => row.configure(cloudflare, [structuredClone(row.rule), structuredClone(row.rule)]),
      });

      await assert.rejects(run(), {
        message: `config names the rule "${row.rule.name}" twice: a rule is matched by its name, so each name appears once in the list`,
      });
      assert.deepStrictEqual(api.mutations(), []);
    });

    test(`${row.step}: a zone that holds config's rules in another order gets one write that puts them in config's, each under its id, then stays put`, async () => {
      const both = { configure: (cloudflare) => row.configure(cloudflare, [structuredClone(row.rule), { ...structuredClone(row.rule), name: 'Fixture: Second' }]) };
      const inOrder = asRead((await runStep(row, [], both)).written);
      assert.deepStrictEqual(inOrder.map((rule) => rule.description), [row.rule.name, 'Fixture: Second']);

      const first = await runStep(row, inOrder.toReversed(), both);

      assert.strictEqual(first.writes.length, 1);
      assert.deepStrictEqual(
        first.written.map(({ id, description }) => [id, description]),
        inOrder.map(({ id, description }) => [id, description]),
      );

      const second = await runStep(row, asRead(first.written), both);
      assert.deepStrictEqual(second.writes, []);
    });

    // An update's address names a ruleset by its id, so the phase in the body tells the five apart
    test(`${row.step}: a refused update fails the step, and the service, with the line for ${row.permission}, Cloudflare's reason at its end`, async () => {
      const { api, serve } = stepWorld(row, [], { refuse: forbidden });

      const result = await serve();

      assert.strictEqual(api.mutations().length, 1, 'the write was sent');
      assertRefusedAlone(result, row.step, new RegExp(`CLOUDFLARE_TOKEN is missing the permission "${escapeRegex(row.permission)}".*Authentication error`));
    });
  }

  test('a configured rule that comes back with its keys in another order is not written, on the configuration and the response-header step', async () => {
    const tls = stepNamed('rules-configuration');
    for (const row of [
      { ...tls, rule: { ...tls.rule, settings: { ssl: 'strict', browser_check: true } } },
      stepNamed('rules-response-headers'),
    ]) {
      const { writes } = await runStep(row, reversedKeys(await converged(row)));

      assert.deepStrictEqual(writes, [], row.step);
    }
  });

  test('rules-response-headers: a rule with no `enabled` key keeps the live rule\'s, on or off, and is created on', async () => {
    const headers = stepNamed('rules-response-headers');
    const { enabled, ...rule } = headers.rule;
    const row = { ...headers, rule };
    const [live] = await converged(headers);

    for (const state of [true, false]) {
      const matching = await runStep(row, [{ ...live, enabled: state }]);
      assert.deepStrictEqual(matching.writes, [], `enabled: ${state}`);

      const drifted = await runStep(row, [{ ...live, expression: 'false', enabled: state }]);
      assert.strictEqual(drifted.written[0].enabled, state, 'an update for another key keeps it');
    }

    const created = await runStep(row, []);
    assert.strictEqual(created.written[0].enabled, true);
  });

  test('rules-security: a products list in another order is written back in config\'s order', async () => {
    const security = stepNamed('rules-security');
    const row = { ...security, rule: { ...security.rule, skipProducts: ['waf', 'rateLimit'] } };
    const [live] = await converged(row);
    live.action_parameters.products = ['rateLimit', 'waf'];

    const { writes, written } = await runStep(row, [live]);

    assert.strictEqual(writes.length, 1);
    assert.deepStrictEqual(written[0].action_parameters.products, ['waf', 'rateLimit']);
  });

  test('a run that drops a twin names it by name and id on the one removed line, and a dry run prints the same line and writes nothing', async (t) => {
    const row = stepNamed('rules-response-headers');
    const [kept] = await converged(row);
    const zone = [kept, twinOf(kept)];
    const lines = captureConsole(t);

    await runStep(row, zone);
    const removed = removedNames(lines.splice(0));

    assert.deepStrictEqual(removed, [[`"${row.rule.name}" (cf-twin)`]]);

    const dry = await runStep(row, zone, { options: { dryRun: true } });

    assert.deepStrictEqual(removedNames(lines), removed);
    assert.deepStrictEqual(dry.writes, []);
  });

  test('rules-security: a rule with no description beside the configured one is left out of the list written back', async () => {
    const row = stepNamed('rules-security');

    const { written } = await runStep(row, [...await converged(row), nameless(row)]);

    assert.ok(written, 'dropping the nameless rule is a write');
    assert.strictEqual(written.some((rule) => rule.id === 'anon-1'), false);
  });

  test('rules-response-headers: a hand-made rule beside matching ones is dropped in one write, and the next run writes nothing', async () => {
    const row = stepNamed('rules-response-headers');

    const first = await runStep(row, [handMade(row), ...await converged(row)]);

    assert.strictEqual(first.writes.length, 1);
    assert.deepStrictEqual(first.written.map((rule) => rule.description), [row.rule.name], 'config\'s rules alone');

    const second = await runStep(row, asRead(first.written));
    assert.deepStrictEqual(second.writes, []);
  });

  test('an empty or unset rule list over a zone holding rules writes the ruleset back empty', async () => {
    const redirect = stepNamed('rules-redirect');
    const emptied = await runStep(redirect, [handMade(redirect), ...await converged(redirect)], {
      configure: (cloudflare) => redirect.configure(cloudflare, []),
    });
    assert.strictEqual(emptied.writes.length, 1);
    assert.deepStrictEqual(emptied.written, []);

    const configuration = stepNamed('rules-configuration');
    const unset = await runStep(configuration, [handMade(configuration), ...await converged(configuration)], {
      configure: configuration.unset,
    });
    assert.strictEqual(unset.writes.length, 1);
    assert.deepStrictEqual(unset.written, []);
  });

  test('a phase with no ruleset and an empty list writes nothing, on every rule step', async () => {
    for (const row of STEPS) {
      const { writes } = await runStep(row, null, { configure: (cloudflare) => row.configure(cloudflare, []) });

      assert.deepStrictEqual(writes, [], `${row.step} created a ruleset for nothing`);
    }
  });

  test('rules-security: a run that drops rules prints one line naming each of them', async (t) => {
    const row = stepNamed('rules-security');
    const live = [handMade(row), nameless(row), ...await converged(row)];
    const lines = captureConsole(t);

    await runStep(row, live);

    const removed = removedNames(lines);
    assert.strictEqual(removed.length, 1, 'one removed line');
    assert.deepStrictEqual(removed[0].toSorted(), ['"Office: Block the old VPN range"', 'anon-1']);
  });

  // ─── Cache rules ─────────────────────────────────────────────────────────────
  test('cache-rules: a rule with a stale TTL is updated in one PUT', async () => {
    const ensureCacheRules = require('../../../src/services/edge/ensure/cache-rules.js');
    const config = brandConfig();
    const cache = config.edge.providers.cloudflare.cacheRules[0];

    const api = fakeApi({
      responses: {
        [`GET ${entrypoint('http_request_cache_settings')}`]: {
          id: 'rs-cache', kind: 'zone', phase: 'http_request_cache_settings', name: 'Cache Rules', description: 'managed',
          rules: [{
            id: 'cr1', description: cache.name, expression: cache.expression, enabled: true,
            action: 'set_cache_settings',
            action_parameters: { cache: true, edge_ttl: { mode: 'override_origin', default: 100 }, browser_ttl: { mode: 'override_origin', default: 100 } },
          }],
        },
        'PUT /zones/zone-1/rulesets/rs-cache': {},
      },
    });

    await ensureCacheRules(handlerContext(config, api));

    assert.strictEqual(api.mutations().length, 1);
    const put = api.call('PUT', '/zones/zone-1/rulesets/rs-cache');
    assert.strictEqual(put.body.rules.length, config.edge.providers.cloudflare.cacheRules.length);
    assert.strictEqual(put.body.rules.find((rule) => rule.description === cache.name).action_parameters.edge_ttl.default, cache.edgeTtl);
  });

  // A rule already at 0 on the zone is converged: the diff must not see a
  // difference the `||` default invented and PUT a needless update every run.
  test('cache-rules: a rule already at a 0 TTL needs no update', async () => {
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
            id: 'cr1', description: 'HTML: No Browser Cache', expression: 'true', enabled: true,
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

    await ensureCacheRules(handlerContext(config, api));

    assert.deepStrictEqual(api.mutations(), []);
  });

  // ─── Redirect rules ──────────────────────────────────────────────────────────
  /** A redirect rule as the zone holds it once a run wrote `rule`. */
  const redirectOnZone = (rule, id) => ({
    id, description: rule.name, expression: rule.expression, enabled: rule.enabled,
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

    await ensureRedirect(handlerContext(config, api));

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

  test('rules-redirect: converged rules mutate nothing, and a dry run plans instead of writing', async () => {
    const ensureRedirect = require('../../../src/services/edge/ensure/rules-redirect.js');
    const config = brandConfig();
    config.edge.providers.cloudflare.rules.redirect.push(QR_RULE);

    const responses = {
      [`GET ${entrypoint('http_request_dynamic_redirect')}`]: {
        id: 'rs-redirect', kind: 'zone', phase: 'http_request_dynamic_redirect', name: 'Redirect Rules',
        rules: config.edge.providers.cloudflare.rules.redirect.map((rule, index) => redirectOnZone(rule, `rr${index + 1}`)),
      },
    };

    const convergedApi = fakeApi({ responses });
    await ensureRedirect(handlerContext(config, convergedApi));
    assert.deepStrictEqual(convergedApi.mutations(), [], 'a converged ruleset is a zero-mutation read');

    // Drift the live status code so the dry run has something to plan
    const drifted = fakeApi({ responses: structuredClone(responses) });
    drifted.responses[`GET ${entrypoint('http_request_dynamic_redirect')}`]
      .rules[1].action_parameters.from_value.status_code = 302;

    const context = handlerContext(config, drifted, { options: { dryRun: true } });
    await ensureRedirect(context);

    assert.deepStrictEqual(context.changes.map(({ status }) => status), ['planned']);
    assert.deepStrictEqual(drifted.mutations(), [], 'a dry run writes nothing');
  });

  // ─── Email routing ───────────────────────────────────────────────────────────
  for (const status of ['unconfigured', 'misconfigured', 'ready']) {
    test(`email-routing: a zone whose mail routing is off (${status}) has it turned on, then gets its rule, and a dry run plans both`, async () => {
      const world = { rules: [], routing: { enabled: false, status } };
      const { api, serve } = routingWorld(world);

      const result = await serve();

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(api.mutations().map(({ method, endpoint }) => `${method} ${endpoint}`), [`POST ${ROUTING}/enable`, `POST ${ROUTING}/rules`]);

      const dry = routingWorld({ ...world, options: { dryRun: true } });
      assert.deepStrictEqual(ended(await dry.serve()), ['planned', 'planned']);
      assert.deepStrictEqual(dry.api.mutations(), []);
    });
  }

  test('email-routing: mail routing that is still off after it was turned on is a warning and no failure, and the rule is written all the same', async () => {
    const { api, serve } = routingWorld({ rules: [], routing: { stuck: true } });

    const result = await serve();

    assert.deepStrictEqual(api.mutations().map(({ method, endpoint }) => `${method} ${endpoint}`), [`POST ${ROUTING}/enable`, `POST ${ROUTING}/rules`]);
    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['email-routing']);
  });

  test('email-routing: a rule for an address config does not list is deleted, whatever its name', async () => {
    const sales = forwardRule('t-sales', 'Sales desk', 'sales', 'sales@corp.test');
    const billing = forwardRule('t-billing', `Forward billing@${DOMAIN}`, 'billing', 'billing@corp.test');

    const { zone } = await runRouting({ rules: [OMEGA_SUPPORT, sales, billing] });

    assert.deepStrictEqual(zone.map((rule) => rule.tag), ['t-support']);
  });

  test('email-routing: a rule for an address config sends elsewhere ends with config\'s inbox alone', async () => {
    const moved = forwardRule('t-moved', 'Support desk', 'support', 'old-desk@corp.test');

    const { zone } = await runRouting({ rules: [moved] });

    assert.deepStrictEqual(destinations(zone, 'support'), ['help@corp.test']);
  });

  test('email-routing: the old rule of an address stays until the new one is made, so the address is never without one', async () => {
    const rules = [forwardRule('t-moved', 'Support desk', 'support', 'old-desk@corp.test')];

    const { api } = await runRouting({ rules });
    const writes = api.mutations();
    assert.ok(writes.length > 0);
    writes.forEach((write, index) => {
      const zone = replayRouting(rules, writes.slice(0, index + 1));
      assert.ok(destinations(zone, 'support').length > 0, `nothing forwards support after ${write.method} ${write.endpoint}`);
    });

    const refused = await runRouting({ rules, refuse: ({ body }) => { if (body?.actions?.[0].value?.includes('help@corp.test')) forbidden(); } });
    assert.ok(!refused.api.mutations().some(({ method }) => method === 'DELETE'), 'the new one was refused, so the old one stays');
  });

  for (const [label, refuse] of [['waits for its inbox', unconfirmedInbox], ['is refused', forbidden]]) {
    test(`email-routing: the catch-all stays on while the rule that takes its place ${label}`, async () => {
      const { api } = await runRouting({
        rules: [], catchAll: OFFICE_CATCH_ALL,
        refuse: ({ method, endpoint }) => { if (method === 'POST' && endpoint === `${ROUTING}/rules`) refuse(); },
      });

      assert.ok(api.call('POST', `${ROUTING}/rules`), 'the rule was tried');
      assert.deepStrictEqual(catchAllWrites(api), []);
    });
  }

  test('email-routing: a zone with more rules than Cloudflare lists in a page has each one seen, so nothing is written', async () => {
    const forwarding = Array.from({ length: 55 }, (_, index) => ({ from: `desk-${index}`, to: `desk-${index}@corp.test` }));
    const rules = forwarding.map(({ from, to }, index) => forwardRule(`t-${index}`, `Forward ${from}@${DOMAIN}`, from, to));

    const { api } = await runRouting({ rules, forwarding });

    assert.deepStrictEqual(api.mutations(), []);
  });

  test('email-routing: a configured forward that is turned off ends up on', async () => {
    const { zone } = await runRouting({ rules: [{ ...OMEGA_SUPPORT, enabled: false }] });

    assert.deepStrictEqual(destinations(zone, 'support'), ['help@corp.test']);
  });

  test('email-routing: a drop rule config does not name is deleted', async () => {
    const drop = {
      tag: 't-drop', name: 'Drop spam', enabled: true,
      matchers: [{ type: 'literal', field: 'to', value: `spam@${DOMAIN}` }], actions: [{ type: 'drop' }],
    };

    const { zone } = await runRouting({ rules: [OMEGA_SUPPORT, drop] });

    assert.strictEqual(zone.some((rule) => rule.tag === 't-drop'), false);
  });

  test('email-routing: a catch-all that is on under a name of its own is turned off when config has none', async () => {
    const { api } = await runRouting({ rules: [OMEGA_SUPPORT], catchAll: OFFICE_CATCH_ALL });

    const writes = catchAllWrites(api);
    assert.strictEqual(writes.length, 1);
    assert.strictEqual(writes[0].enabled, false);
  });

  test('email-routing: forwarding false removes every rule and turns the catch-all off; an empty list that cannot be asked writes nothing', async () => {
    const sales = forwardRule('t-sales', 'Sales desk', 'sales', 'sales@corp.test');
    const rules = [OMEGA_SUPPORT, sales];

    const off = await runRouting({ rules, catchAll: OFFICE_CATCH_ALL, forwarding: false });

    assert.deepStrictEqual(off.zone, []);
    assert.deepStrictEqual(catchAllWrites(off.api).map((body) => body.enabled), [false]);

    const unanswered = await runRouting({
      rules, catchAll: OFFICE_CATCH_ALL, forwarding: [], options: { env: ownEnv({ OMEGA_NON_INTERACTIVE: '1' }) },
    });

    assert.deepStrictEqual(unanswered.api.mutations(), []);
  });

  test('email-routing: forwarding false prints the one removed line naming each forward and the catch-all, and a dry run prints it and writes nothing', async (t) => {
    const sales = forwardRule('t-sales', 'Sales desk', 'sales', 'sales@corp.test');
    const zone = { rules: [OMEGA_SUPPORT, sales], catchAll: OFFICE_CATCH_ALL, forwarding: false };
    const named = [`support@${DOMAIN} → help@corp.test`, `sales@${DOMAIN} → sales@corp.test`, 'catch-all'].toSorted();
    const lines = captureConsole(t);

    await runRouting(zone);
    const removed = removedNames(lines.splice(0));

    assert.strictEqual(removed.length, 1, 'one removed line');
    assert.deepStrictEqual(removed[0].toSorted(), named);

    const dry = await runRouting({ ...zone, options: { dryRun: true } });

    assert.deepStrictEqual(removedNames(lines).map((names) => names.toSorted()), [named]);
    assert.deepStrictEqual(dry.api.mutations(), []);
  });

  test('email-routing: a second rule forwarding a configured address to its inbox is deleted and named by its tag, the first kept, then the zone stays put', async (t) => {
    const twin = forwardRule('t-support-2', 'Support copy', 'support', 'help@corp.test');
    const lines = captureConsole(t);

    const first = await runRouting({ rules: [OMEGA_SUPPORT, twin] });

    assert.deepStrictEqual(first.zone.map((rule) => rule.tag), ['t-support']);
    assert.deepStrictEqual(removedNames(lines), [[`support@${DOMAIN} → help@corp.test (t-support-2)`]]);

    const second = await runRouting({ rules: first.zone });
    assert.deepStrictEqual(second.api.mutations(), []);
  });

  for (const [label, forwarding] of [
    ['to one inbox', [{ from: 'support', to: 'help@corp.test' }, { from: 'support', to: 'help@corp.test' }]],
    ['to two inboxes', [{ from: 'support', to: 'help@corp.test' }, { from: 'support', to: 'desk@corp.test' }]],
  ]) {
    test(`email-routing: a forwarding list naming one address twice ${label} rejects naming it and writes nothing, in a dry run too`, async () => {
      for (const options of [{}, { dryRun: true }]) {
        const { api, run } = routingWorld({ rules: [OMEGA_SUPPORT], forwarding, options });

        await assert.rejects(run(), {
          message: 'config names the forwarding rule "support" twice: a forwarding rule is matched by its address, so each address appears once in the list',
        });
        assert.deepStrictEqual(api.mutations(), [], JSON.stringify(options));
      }
    });
  }

  test('email-routing: a forwarding list naming the catch-all twice rejects naming *', async () => {
    const { run } = routingWorld({
      rules: [],
      forwarding: [{ from: '*', to: 'help@corp.test' }, { from: '*', to: 'desk@corp.test' }],
    });

    await assert.rejects(run(), {
      message: 'config names the forwarding rule "*" twice: a forwarding rule is matched by its address, so each address appears once in the list',
    });
  });
});
