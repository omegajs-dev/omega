/**
 * The domain service's email routing, over the recording fake of a Cloudflare zone: which brands
 * get it, when it is turned on, and the zone's forwarding rules, of which config is the whole
 * list. The forwarding ask is driven through real prompts on a fake terminal, and its answer
 * lands in a real config/omega.json5. When the zone has to be active first is zone-wait.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const JSON5 = require('json5');

const opener = require('@omega.js/devkit/open');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');
const { OPERATIONS } = require('../../../src/config.js');
const ensureEmailRouting = require('../../../src/services/domain/ensure/email-routing.js');
const service = require('../../../src/services/domain/index.js');
const { operationsOf, ended, wordsOf, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { throughWaits } = require('../../lib/cloud-fixture.js');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');
const {
  DOMAIN, ZONE, ACCOUNT_ID, ROUTING, brandConfig, fakeApi, mailRouting, handlerContext, forbidden, serverError, unconfirmedInbox, removedNames,
} = require('../../lib/edge-fixture.js');
const { openTtyPrompt } = require('../../lib/interactive.js');

// Tests must never see a real token from the shell environment
applyEnv({ CLOUDFLARE_TOKEN: undefined, NAMECHEAP_USERNAME: undefined, NAMECHEAP_API_KEY: undefined });

const RECORDS = '/zones/zone-1/dns_records';
const INBOXES = `/accounts/${ACCOUNT_ID}/email/routing/addresses`;

// ─── Fixtures ────────────────────────────────────────────────────────────────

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

/** A mail server the zone holds at the domain. */
const mailServer = (content) => ({ id: `mail-${content}`, type: 'MX', name: DOMAIN, content, priority: 10, comment: 'Fixture mail' });

/** The brand's config with Cloudflare as the mailbox provider and the addresses to forward: `support` alone by default. */
function mailConfig(forwarding = [{ from: 'support', to: 'help@corp.test' }]) {
  const config = brandConfig();
  config.domain.email = { providers: { cloudflare: {} }, forwarding };
  return config;
}

/** The domain service over a zone. Its switch is off, so no registrar is asked for and the mail alone runs. */
function runMail(config, api, options = {}, extra = {}) {
  config.domain.enabled = false;
  return runService(config, api, options, extra);
}

/** The domain service, setup included, over every operation in order. */
function runService(config, api, options = {}, extra = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: makeBrandRoot(ASK_CONFIG),
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: ['web'], targets: [] },
    targets: [],
    operations: OPERATIONS.domain,
    options,
    serviceData: {},
    cloudflareApi: api,
    ...extra,
  });
}

/**
 * The email-routing step over a zone holding `rules`, `catchAll` and the DNS `records`, config
 * forwarding `support` alone unless `forwarding` says otherwise, each write put
 * to `refuse`. `routing` says how the zone's mail routing stands, on by default.
 * Answers the api, `run`, which starts the step once, and `serve`, which runs it
 * through the service.
 */
function routingWorld({
  rules, catchAll = { enabled: false }, forwarding, records = [], routing = { enabled: true }, options = {}, refuse, responses: more = {},
}) {
  const config = mailConfig(forwarding);
  const responses = {
    ...mailRouting(routing),
    [`GET ${RECORDS}`]: records,
    [`GET ${ROUTING}/rules`]: structuredClone(rules),
    [`GET ${ROUTING}/rules/catch_all`]: structuredClone(catchAll),
    [`POST ${ROUTING}/rules`]: {},
    [`PUT ${ROUTING}/rules/catch_all`]: {},
    // The mail Cloudflare sends an inbox nobody confirmed
    'GET /zones/zone-1': { ...ZONE, account: { id: ACCOUNT_ID } },
    [`POST ${INBOXES}`]: {},
    ...more,
  };
  for (const rule of rules) {
    responses[`PUT ${ROUTING}/rules/${rule.tag}`] = {};
    responses[`DELETE ${ROUTING}/rules/${rule.tag}`] = {};
  }
  const api = fakeApi({ zones: [ZONE], responses, refuse });

  return {
    api,
    config,
    run: () => ensureEmailRouting(handlerContext(config, api, { brandId: 'fixture-brand', options })),
    serve: () => runMail(config, api, options),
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

/** Each write as `METHOD address`. */
const written = (api) => api.mutations().map(({ method, endpoint }) => `${method} ${endpoint}`);

// What turning routing on and one new rule come to
const TURNED_ON = [`POST ${ROUTING}/enable`, `POST ${ROUTING}/rules`];

const ASK_CONFIG = `{
  // Fixture Brand: the forwarding answer lands here
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://${DOMAIN}' },
}
`;

describe('email-routing', () => {
  // ─── Which brands get it ─────────────────────────────────────────────────────
  for (const [what, domain] of [['no registrar in its config', { providers: {} }], ['domain.enabled: false', { enabled: false, providers: { namecheap: {} } }]]) {
    test(`a brand with ${what} has its mail turned on all the same, and its nameservers left alone`, async (t) => {
      captureConsole(t);
      const { api, config } = routingWorld({ rules: [], routing: { enabled: false } });
      Object.assign(config.domain, domain);

      const result = await runService(config, api);

      assert.strictEqual(result.status, 'success', JSON.stringify(result.failed ?? result.warned));
      assert.deepStrictEqual(written(api), TURNED_ON);
      assert.deepStrictEqual([...new Set(operationsOf(result.changes))], ['email-routing']);
    });
  }

  for (const [what, change] of [
    ['whose mailbox provider is another', (config) => { config.domain.email.providers = { squarespace: {} }; }],
    ['whose zone omega leaves alone', (config) => { config.edge.providers.cloudflare.enabled = false; }],
    ['on a subdomain, whose mail is its parent\'s', (config) => { config.brand.url = `https://app.${DOMAIN}`; }],
  ]) {
    test(`a brand ${what} gets no mail step, and Cloudflare is asked nothing`, async (t) => {
      captureConsole(t);
      const { api, config } = routingWorld({ rules: [], routing: { enabled: false } });
      change(config);

      const result = await runMail(config, api);

      assert.strictEqual(result.status, 'skipped');
      assert.match(result.reason, /domain\.enabled = false/);
      assert.deepStrictEqual(api.calls, []);
    });
  }

  test('a brand with no registrar and no CLOUDFLARE_TOKEN is skipped, and the line names the token', async (t) => {
    captureConsole(t);

    const result = await runMail(mailConfig(), undefined);

    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /CLOUDFLARE_TOKEN/);
  });

  // ─── Turned on, or not ───────────────────────────────────────────────────────
  for (const status of ['unconfigured', 'misconfigured', 'ready']) {
    test(`a zone whose mail routing is off (${status}) has it turned on, then gets its rule, and a dry run plans both`, async (t) => {
      const lines = captureConsole(t);
      const world = { rules: [], routing: { enabled: false, status } };
      const { api, serve } = routingWorld(world);

      const result = await serve();

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(written(api), TURNED_ON);

      lines.length = 0;
      const dry = routingWorld({ ...world, options: { dryRun: true } });
      const planned = await dry.serve();
      assert.deepStrictEqual(ended(planned), ['planned', 'planned']);
      assert.deepStrictEqual(unsaid(planned, lines), []);
      assert.deepStrictEqual(dry.api.mutations(), []);
    });
  }

  test('with no terminal, mail routing Cloudflare has on at the third look ends well in one run', async (t) => {
    captureConsole(t);
    const { api, serve } = routingWorld({ rules: [], routing: { stuck: true } });
    let looks = 0;
    api.responses[`GET ${ROUTING}`] = () => {
      if (api.call('POST', `${ROUTING}/enable`)) looks += 1;
      return looks < 3 ? { enabled: false, status: 'unconfigured' } : { enabled: true, status: 'ready' };
    };

    const result = await throughWaits(t, serve);

    assert.strictEqual(result.status, 'success', JSON.stringify(result.warned));
    assert.deepStrictEqual(written(api), TURNED_ON);
  });

  test('mail routing that stays off once the wait is over is a warning with the command, and the rule is written all the same', async (t) => {
    captureConsole(t);
    const { api, serve } = routingWorld({ rules: [], routing: { stuck: true } });

    const result = await throughWaits(t, serve);

    assert.deepStrictEqual(written(api), TURNED_ON);
    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['email-routing']);
    assert.match(result.warned[0].reason, /finish it with npx omega manage --service=domain$/);
  });

  const CORP_MAIL = { type: 'MX', name: '@', content: 'mx.corp-mail.test', priority: 10, comment: 'Fixture mail' };
  for (const [what, records, own] of [
    ['omega does not know', [mailServer('mx.corp-mail.test')], []],
    ['the brand writes in dns.records and the zone holds', [mailServer('mx.corp-mail.test')], [CORP_MAIL]],
    ['the brand writes in dns.records and the zone does not hold yet', [], [CORP_MAIL]],
  ]) {
    test(`mail routing is not turned on beside a mail server ${what}, and the step warns and names it`, async (t) => {
      captureConsole(t);
      const { api, config, serve } = routingWorld({ rules: [], routing: { enabled: false }, records });
      config.edge.providers.cloudflare.dns.records = own;

      const result = await serve();

      assert.deepStrictEqual(api.mutations(), []);
      assert.strictEqual(result.failed, undefined);
      assert.deepStrictEqual(operationsOf(result.warned), ['email-routing']);
      assert.match(result.warned[0].reason, /mx\.corp-mail\.test/);
    });
  }

  test('beside the servers of an earlier provider a dry run plans the routing: the edge service takes them away first', async (t) => {
    captureConsole(t);
    const world = { rules: [], routing: { enabled: false }, records: [mailServer('mxa.mailgun.org')] };

    assert.deepStrictEqual(ended(await routingWorld({ ...world, options: { dryRun: true } }).serve()), ['planned', 'planned']);

    // In a real run one that is still there was refused to go
    const { api, serve } = routingWorld(world);
    assert.match((await serve()).warned[0].reason, /mxa\.mailgun\.org/);
    assert.deepStrictEqual(api.mutations(), []);
  });

  for (const [what, read] of [['the routing', `GET ${ROUTING}`], ['the mail servers', `GET ${RECORDS}`]]) {
    for (const [code, refusal, reason, goesOn] of [[403, forbidden, /Authentication error/, true], [500, serverError, /Internal server error/, false]]) {
      test(`the read of ${what} answered with ${code} stops the step, nothing is written, and the run ${goesOn ? 'goes on to find what else the token lacks' : 'ends there'}`, async (t) => {
        captureConsole(t, ['log', 'warn', 'error']);
        const { api, serve } = routingWorld({ rules: [], routing: { enabled: false }, responses: { [read]: refusal } });

        const result = await serve();

        assert.deepStrictEqual(api.mutations(), []);
        assert.strictEqual(result.status, 'error');
        assert.deepStrictEqual(operationsOf(result.failed), ['email-routing']);
        assert.match(result.failed[0].reason, reason);
        assert.strictEqual(Boolean(result.goOn), goesOn);
      });
    }
  }

  // ─── The rules ───────────────────────────────────────────────────────────────
  test('a converged catch-all and its rules are a no-op', async () => {
    const { api } = await runRouting({
      rules: [OMEGA_SUPPORT], catchAll: OFFICE_CATCH_ALL, forwarding: [{ from: '*', to: 'office@corp.test' }, { from: 'support', to: 'help@corp.test' }],
    });

    assert.deepStrictEqual(api.mutations(), []);
  });

  test('a rule for an address config does not list is deleted, whatever its name', async () => {
    const sales = forwardRule('t-sales', 'Sales desk', 'sales', 'sales@corp.test');
    const billing = forwardRule('t-billing', `Forward billing@${DOMAIN}`, 'billing', 'billing@corp.test');

    const { zone } = await runRouting({ rules: [OMEGA_SUPPORT, sales, billing] });

    assert.deepStrictEqual(zone.map((rule) => rule.tag), ['t-support']);
  });

  test('a rule for an address config sends elsewhere ends with config\'s inbox alone', async () => {
    const moved = forwardRule('t-moved', 'Support desk', 'support', 'old-desk@corp.test');

    const { zone } = await runRouting({ rules: [moved] });

    assert.deepStrictEqual(destinations(zone, 'support'), ['help@corp.test']);
  });

  test('the old rule of an address stays until the new one is made, so the address is never without one', async () => {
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
    test(`the catch-all stays on while the rule that takes its place ${label}`, async () => {
      const { api } = await runRouting({
        rules: [], catchAll: OFFICE_CATCH_ALL,
        refuse: ({ method, endpoint }) => { if (method === 'POST' && endpoint === `${ROUTING}/rules`) refuse(); },
      });

      assert.ok(api.call('POST', `${ROUTING}/rules`), 'the rule was tried');
      assert.deepStrictEqual(catchAllWrites(api), []);
    });
  }

  test('a zone with more rules than Cloudflare lists in a page has each one seen, so nothing is written', async () => {
    const forwarding = Array.from({ length: 55 }, (_, index) => ({ from: `desk-${index}`, to: `desk-${index}@corp.test` }));
    const rules = forwarding.map(({ from, to }, index) => forwardRule(`t-${index}`, `Forward ${from}@${DOMAIN}`, from, to));

    const { api } = await runRouting({ rules, forwarding });

    assert.deepStrictEqual(api.mutations(), []);
  });

  test('a configured forward that is turned off ends up on', async () => {
    const { zone } = await runRouting({ rules: [{ ...OMEGA_SUPPORT, enabled: false }] });

    assert.deepStrictEqual(destinations(zone, 'support'), ['help@corp.test']);
  });

  test('a drop rule config does not name is deleted', async () => {
    const drop = {
      tag: 't-drop', name: 'Drop spam', enabled: true,
      matchers: [{ type: 'literal', field: 'to', value: `spam@${DOMAIN}` }], actions: [{ type: 'drop' }],
    };

    const { zone } = await runRouting({ rules: [OMEGA_SUPPORT, drop] });

    assert.strictEqual(zone.some((rule) => rule.tag === 't-drop'), false);
  });

  test('a catch-all that is on under a name of its own is turned off when config has none', async () => {
    const { api } = await runRouting({ rules: [OMEGA_SUPPORT], catchAll: OFFICE_CATCH_ALL });

    const writes = catchAllWrites(api);
    assert.strictEqual(writes.length, 1);
    assert.strictEqual(writes[0].enabled, false);
  });

  test('forwarding false removes every rule and turns the catch-all off; an empty list that cannot be asked writes nothing', async () => {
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

  test('forwarding false prints the one removed line naming each forward and the catch-all, and a dry run prints it and writes nothing', async (t) => {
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

  test('a second rule forwarding a configured address to its inbox is deleted and named by its tag, the first kept, then the zone stays put', async (t) => {
    const twin = forwardRule('t-support-2', 'Support copy', 'support', 'help@corp.test');
    const lines = captureConsole(t);

    const first = await runRouting({ rules: [OMEGA_SUPPORT, twin] });

    assert.deepStrictEqual(first.zone.map((rule) => rule.tag), ['t-support']);
    assert.deepStrictEqual(removedNames(lines), [[`support@${DOMAIN} → help@corp.test (t-support-2)`]]);

    const second = await runRouting({ rules: first.zone });
    assert.deepStrictEqual(second.api.mutations(), []);
  });

  for (const [label, from, forwarding] of [
    ['one address to one inbox', 'support', [{ from: 'support', to: 'help@corp.test' }, { from: 'support', to: 'help@corp.test' }]],
    ['one address to two inboxes', 'support', [{ from: 'support', to: 'help@corp.test' }, { from: 'support', to: 'desk@corp.test' }]],
    ['the catch-all', '*', [{ from: '*', to: 'help@corp.test' }, { from: '*', to: 'desk@corp.test' }]],
  ]) {
    test(`a forwarding list naming ${label} twice rejects naming it and writes nothing, in a dry run too`, async () => {
      for (const options of [{}, { dryRun: true }]) {
        const { api, run } = routingWorld({ rules: [OMEGA_SUPPORT], forwarding, options });

        await assert.rejects(run(), {
          message: `config names the forwarding rule "${from}" twice: a forwarding rule is matched by its address, so each address appears once in the list`,
        });
        assert.deepStrictEqual(api.mutations(), [], JSON.stringify(options));
      }
    });
  }

  // ─── An inbox that has to confirm ────────────────────────────────────────────
  test('a rule to an inbox nobody confirmed is a warning that says so and gets the mail sent, and the other rule is written', async (t) => {
    captureConsole(t);
    const { api, serve } = routingWorld({
      rules: [],
      forwarding: [{ from: 'support', to: 'new@corp.test' }, { from: 'sales', to: 'desk@corp.test' }],
      refuse: ({ endpoint, body }) => { if (endpoint === `${ROUTING}/rules` && body.actions[0].value.includes('new@corp.test')) unconfirmedInbox(); },
    });

    const result = await serve();

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['email-routing']);
    const [waiting, ...others] = result.changes.filter(({ status }) => status === 'waiting');
    assert.deepStrictEqual(others, []);
    assert.match(waiting.reason, /confirm|verif/i);
    assert.match(`${waiting.what} ${waiting.reason}`, /new@corp\.test/);
    assert.ok(api.call('POST', INBOXES), 'Cloudflare was asked to send its mail');
    const sent = api.mutations().filter(({ endpoint }) => endpoint === `${ROUTING}/rules`).map(({ body }) => body.actions[0].value[0]);
    assert.ok(sent.includes('desk@corp.test'), sent.join(', '));
  });

  test('a run in a terminal opens the dashboard and retries the write once the inbox has confirmed', async (t) => {
    captureConsole(t);
    let attempts = 0;
    const { api, serve } = routingWorld({
      rules: [],
      forwarding: [{ from: 'support', to: 'new@corp.test' }],
      responses: {
        [`POST ${ROUTING}/rules`]: () => {
          attempts += 1;
          if (attempts === 1) unconfirmedInbox();
          return {};
        },
      },
    });
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = serve();
    await tty.answer('Press Enter to open the Email Routing page', '\r');
    const result = await run;

    assert.strictEqual(result.status, 'success', 'the rule was made, so nothing waits');
    assert.ok(ended(result).includes('made'));
    assert.deepStrictEqual(opened, ['https://dash.cloudflare.com/?to=/:account/email-service/routing']);
    const asked = api.mutations().filter(({ endpoint }) => endpoint === INBOXES);
    assert.deepStrictEqual(asked.map(({ body }) => body.email), ['new@corp.test'], 'the inbox is asked once');
    assert.strictEqual(attempts, 2); // initial write + the poll's retry after verification
  });

  test('an inbox Cloudflare refuses to ask is waited for by nobody, in a terminal too', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const { serve } = routingWorld({
      rules: [],
      forwarding: [{ from: 'support', to: 'new@corp.test' }],
      refuse: ({ method, endpoint }) => {
        if (method === 'POST' && endpoint === `${ROUTING}/rules`) unconfirmedInbox();
        if (endpoint === INBOXES) forbidden();
      },
    });
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const result = await serve();

    assertRefusedAlone(result, 'email-routing', /Authentication error/);
    assert.match(wordsOf(result, 'failed').join(), /new@corp\.test/);
    assert.deepStrictEqual(opened, []);
  });

  // ─── The forwarding ask ──────────────────────────────────────────────────────
  test('an empty forwarding list asks, and the two entries land one rule', async (t) => {
    captureConsole(t);
    const brandRoot = makeBrandRoot(ASK_CONFIG);
    const { api, config } = routingWorld({ rules: [], forwarding: [] });
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = runMail(config, api, {}, { brandRoot });
    await tty.answer('Set up now?', '\r');
    await tty.answer('Address to forward', 'support\r');
    await tty.answer('Inbox it forwards to', 'inbox@example.com\r');
    await run;

    assert.deepStrictEqual(JSON5.parse(readConfigSource(brandRoot)).domain.email.forwarding, [{ from: 'support', to: 'inbox@example.com' }]);
    assert.ok(api.call('POST', `${ROUTING}/rules`), 'the pass went on to write the rule it just landed');
  });

  test('Disable at the forwarding ask lands domain.email.forwarding: false; a second run writes no rule and never asks', async (t) => {
    captureConsole(t);
    const brandRoot = makeBrandRoot(ASK_CONFIG);
    const first = routingWorld({ rules: [], forwarding: [] });
    const tty = openTtyPrompt(); // interactive: a second-run prompt here would hang
    t.after(() => tty.close());

    const run = runMail(first.config, first.api, {}, { brandRoot });
    await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
    await run;

    assert.strictEqual(JSON5.parse(readConfigSource(brandRoot)).domain.email.forwarding, false);

    const again = routingWorld({ rules: [], forwarding: false });
    const result = await runMail(again.config, again.api, {}, { brandRoot });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(again.api.call('POST', `${ROUTING}/rules`), undefined, 'false is "no forwarding rules"');
  });
});
