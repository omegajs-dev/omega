/**
 * Domain service tests — registrar nameserver reconciliation against
 * recording fakes for both APIs (Cloudflare zone lookup + Namecheap DNS).
 * Proves skip semantics, the converged zero-mutation no-op, drift updates,
 * the psl SLD/TLD split (multi-part TLDs), manual-registrar handling, the
 * IP-whitelist walkthrough, a write the registrar refuses, the wait for the zone,
 * and the dry-run guarantee.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');

const { stripVTControlCharacters } = require('node:util');
const JSON5 = require('json5');
const opener = require('@omega.js/devkit/open');
const { OPERATIONS, DEFAULTS } = require('../../../src/config.js');
const service = require('../../../src/services/domain/index.js');
const { NamecheapAPI, API_ACCESS_URL, isWhitelistError } = require('../../../src/services/domain/lib/namecheap-api.js');
const { CloudflareAPI } = require('../../../src/services/edge/lib/cloudflare-api.js');
const { brandRun } = require('../../lib/brand-run.js');
const { operationsOf, ended, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { throughWaits } = require('../../lib/cloud-fixture.js');
const { forbidden } = require('../../lib/edge-fixture.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { waitForOutput, DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');

// Tests must never see real credentials from the shell environment
applyEnv({ CLOUDFLARE_TOKEN: undefined, NAMECHEAP_USERNAME: undefined, NAMECHEAP_API_KEY: undefined });

const DOMAIN = 'fixture-brand.test';
// Cloudflare returns these unsorted — handlers must sort before comparing
const CF_NS = ['rita.ns.cloudflare.com', 'abe.ns.cloudflare.com'];
const CF_NS_SORTED = [...CF_NS].sort();
// A zone Cloudflare made a moment ago and has given no nameservers yet
const BARE_ZONE = { id: 'zone-1', name: DOMAIN, status: 'initializing', name_servers: [] };
// The caller IP Namecheap refuses until it is whitelisted (TEST-NET-3)
const CLIENT_IP = '203.0.113.7';

// ─── Fixtures ────────────────────────────────────────────────────────────────

function brandConfig({ url = `https://${DOMAIN}`, provider = 'namecheap' } = {}) {
  const config = {
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url },
    domain: structuredClone(DEFAULTS.domain),
    targets: { web: { type: 'web' } },
  };
  config.domain.providers = provider ? { [provider]: {} } : {};
  return config;
}

/**
 * Fake CloudflareAPI: the zone lookup the `nameservers` step uses, and the check it
 * asks for once they are set, after which the zone is active. Pass an ARRAY to
 * answer a sequence of lookups (the last entry repeats), which is how a zone that
 * fills in its nameservers mid-wait is fixtured. `check` answers that ask instead,
 * and then the zone stays as it is given.
 */
function fakeCloudflare(zone, { check } = {}) {
  const answers = [zone].flat();
  let isActive = false;
  const api = {
    lookups: [],
    asked: [],
    getZoneByName: async (name) => {
      api.lookups.push(name);
      const answer = answers[Math.min(api.lookups.length - 1, answers.length - 1)];
      return answer && isActive ? { ...answer, status: 'active' } : answer;
    },
    checkActivation: async (zoneId) => {
      api.asked.push(zoneId);
      if (check) return check();
      isActive = true;
      return { success: true, result: { id: zoneId } };
    },
  };
  return api;
}

/**
 * The rejection the client throws for a caller IP that is not on Namecheap's
 * API whitelist — shaped exactly as makeRequest builds it (code off the
 * <Error> element, plus the IP only the client knows).
 */
function whitelistRejection() {
  const error = new Error('Namecheap API error: API Key is invalid or API access has not been enabled');
  error.namecheapCode = '1011102';
  error.clientIp = CLIENT_IP;
  return error;
}

/**
 * Recording fake NamecheapAPI. Records every call; getDns can be made to
 * throw (domain not in the account), or to refuse the first `rejections`
 * reads with the IP-whitelist rejection. `setDnsError` refuses the write.
 */
function fakeNamecheap({ current = [], getDnsError = null, setDnsError = null, rejections = 0 } = {}) {
  const api = { calls: [] };
  let refused = 0;

  api.getDns = async (sld, tld) => {
    api.calls.push({ method: 'getDns', sld, tld });
    if (refused < rejections) {
      refused += 1;
      throw whitelistRejection();
    }
    if (getDnsError) {
      throw new Error(getDnsError);
    }
    return { usingCustom: current.length > 0, nameservers: current };
  };

  api.setCustomNameservers = async (sld, tld, nameservers) => {
    api.calls.push({ method: 'setCustomNameservers', sld, tld, nameservers });
    if (setDnsError) throw new Error(setDnsError);
  };

  api.mutations = () => api.calls.filter((c) => c.method === 'setCustomNameservers');
  return api;
}

function runService(config, { cloudflare, namecheap, options = {}, brandRoot, companyRoot = null } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: brandRoot || '/tmp/omega-manager-domain-unused', // the registrar ask writes config/omega.json5 when given a real root
    companyRoot,
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.domain,
    options,
    serviceData: {},
    cloudflareApi: cloudflare,
    registrarApi: namecheap,
  });
}

// ─── The registrar ask ───────────────────────────────────────────────────────

const REGISTRAR_ASK_CONFIG = `{
  // Fixture Brand: the registrar pick lands here
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://${DOMAIN}' },
}
`;

/** The registrar's credentials, so the ask is the only gate. */
const REGISTRAR_CREDENTIALS = { CLOUDFLARE_TOKEN: 'fixture-cf-token', NAMECHEAP_USERNAME: 'fixture-user', NAMECHEAP_API_KEY: 'fixture-key' };

describe('domain', () => {
  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('domain: headless with no registrar picked skips, printing the line that names domain.providers', async (t) => {
    const lines = captureConsole(t);
    const result = await runService(brandConfig({ provider: null }));
    const printed = stripVTControlCharacters(lines.join('\n'));

    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /domain\.providers/);
    assert.ok(printed.includes('→ Set domain.providers in config/omega.json5, or run manage in a terminal to answer'), `headless line missing from: ${printed}`);
  });

  test('domain: no registrar picked, in a terminal, the owner picks namecheap: it lands and the service goes on with it', async () => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    const namecheap = fakeNamecheap({ current: ['dns1.registrar-servers.com'] });
    const brandRoot = makeBrandRoot(REGISTRAR_ASK_CONFIG);
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig({ provider: null }), {
        cloudflare: fakeCloudflare(zone), namecheap, brandRoot, options: { env: ownEnv(REGISTRAR_CREDENTIALS) },
      });
      await tty.answer('Set up now?', '\r'); // Yes
      // The select lists the registry's registrars; typing jumps to the match
      await tty.answer('namecheap', 'namecheap\r');
      const result = await run;

      assert.deepStrictEqual(JSON5.parse(readConfigSource(brandRoot)).domain.providers, { namecheap: {} });
      assert.strictEqual(result.status, 'success', 'the walk went on with the registrar it just landed');
      assert.deepStrictEqual(namecheap.mutations()[0].nameservers, CF_NS_SORTED);
    } finally {
      tty.close();
    }
  });

  test('domain: a registrar picked in a brand of a company is saved for the company, and the next brand goes on with it unasked', async (t) => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    const { env, companyRoot } = companyMachine('{}', { base: ownEnv(REGISTRAR_CREDENTIALS) });
    const config = `{ brand: { id: 'fixture-brand', url: 'https://${DOMAIN}' }, company: { id: 'fixture-co' }, targets: { web: { type: 'web' } } }\n`;
    const [first, second] = [makeBrandRoot(config), makeBrandRoot(config)];
    const settle = (root, namecheap) => {
      const run = brandRun(root, env);
      return runService(run.brandConfig, { ...run, cloudflare: fakeCloudflare(zone), namecheap });
    };
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const picking = settle(first, fakeNamecheap({ current: ['dns1.registrar-servers.com'] }));
    await tty.answer('Set up now?', '\r');
    await tty.answer('namecheap', 'namecheap\r');
    assert.strictEqual((await picking).status, 'success');
    tty.close();

    assert.deepStrictEqual(JSON5.parse(readConfigSource(companyRoot)).domain.providers, { namecheap: {} });
    assert.strictEqual(readConfigSource(first), config);

    // No terminal: a question here would skip the service
    const next = fakeNamecheap({ current: ['dns1.registrar-servers.com'] });
    assert.strictEqual((await settle(second, next)).status, 'success');
    assert.deepStrictEqual(next.mutations()[0].nameservers, CF_NS_SORTED);
  });

  test('domain: Disable at the registrar ask lands domain.enabled: false and skips', async () => {
    const brandRoot = makeBrandRoot(REGISTRAR_ASK_CONFIG);
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig({ provider: null }), { brandRoot });
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      const result = await run;

      assert.strictEqual(JSON5.parse(readConfigSource(brandRoot)).domain.enabled, false);
      assert.strictEqual(result.status, 'skipped');
    } finally {
      tty.close();
    }
  });

  test('domain: domain.enabled = false skips the service', async () => {
    const config = brandConfig();
    config.domain.enabled = false;

    const result = await runService(config);
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /domain\.enabled/);
  });

  test('domain: a default Pages brand.url is no domain, so setup skips with the one reason', async () => {
    const cloudflare = fakeCloudflare(null);
    const namecheap = fakeNamecheap();

    const result = await runService(brandConfig({ url: 'https://dreamr-design.github.io/dreamr-web' }), { cloudflare, namecheap });

    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage');
    assert.deepStrictEqual(cloudflare.lookups, []);
    assert.deepStrictEqual(namecheap.calls, []);
  });

  test('domain: skips without CLOUDFLARE_TOKEN (zone nameservers are unreadable)', async () => {
    const result = await runService(brandConfig(), { namecheap: fakeNamecheap() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /CLOUDFLARE_TOKEN/);
  });

  test('domain: namecheap provider skips without NAMECHEAP credentials', async () => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'active', name_servers: CF_NS };
    const result = await runService(brandConfig(), { cloudflare: fakeCloudflare(zone) });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /NAMECHEAP_USERNAME/);
  });

  test('domain: manual provider needs no Namecheap credentials', async () => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'active', name_servers: CF_NS };
    const result = await runService(brandConfig({ provider: 'squarespace' }), {
      cloudflare: fakeCloudflare(zone),
    });
    assert.strictEqual(result.status, 'success');
  });

  // ─── Namecheap reconciliation ────────────────────────────────────────────────
  test('domain: converged nameservers are a zero-mutation no-op', async () => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'active', name_servers: CF_NS };
    // Namecheap returns them in a different order — comparison must sort
    const namecheap = fakeNamecheap({ current: [...CF_NS].reverse() });

    const result = await runService(brandConfig(), {
      cloudflare: fakeCloudflare(zone),
      namecheap,
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.changes, undefined);
    assert.strictEqual(namecheap.mutations().length, 0);
  });

  test('domain: a brand.url with a slash at its end works on the zone of the bare domain', async () => {
    const cloudflare = fakeCloudflare({ id: 'zone-1', name: DOMAIN, status: 'active', name_servers: CF_NS });

    await runService(brandConfig({ url: `https://${DOMAIN}/` }), { cloudflare, namecheap: fakeNamecheap({ current: CF_NS }) });

    assert.deepStrictEqual([...new Set(cloudflare.lookups)], [DOMAIN]);
  });

  test('domain: subdomain project manages the PARENT domain\'s nameservers', async () => {
    // playground.omegajs.dev-style brand: the zone AND the registrar entry are
    // the registrable parent — never the subdomain.
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    const cloudflare = fakeCloudflare(zone);
    const namecheap = fakeNamecheap({ current: ['dns1.registrar-servers.com'] });

    const result = await runService(brandConfig({ url: `https://app.${DOMAIN}` }), {
      cloudflare,
      namecheap,
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual([...new Set(cloudflare.lookups)], [DOMAIN]); // parent zone queried, not app.DOMAIN
    const set = namecheap.mutations();
    assert.strictEqual(set.length, 1);
    assert.strictEqual(`${set[0].sld}.${set[0].tld}`, DOMAIN); // registrar write hits the parent
    assert.deepStrictEqual(set[0].nameservers, CF_NS_SORTED);
  });

  test('domain: drifted nameservers are set at Namecheap (sorted)', async () => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    const namecheap = fakeNamecheap({ current: ['dns1.registrar-servers.com', 'dns2.registrar-servers.com'] });

    const result = await runService(brandConfig(), {
      cloudflare: fakeCloudflare(zone),
      namecheap,
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(ended(result, 'nameservers'), ['made']);

    const set = namecheap.mutations();
    assert.strictEqual(set.length, 1);
    assert.deepStrictEqual(set[0], { method: 'setCustomNameservers', sld: 'fixture-brand', tld: 'test', nameservers: CF_NS_SORTED });
  });

  test('nameservers: a refused write fails the step with Namecheap\'s reason, and the run may go on', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    const namecheap = fakeNamecheap({ current: ['dns1.registrar-servers.com'], setDnsError: 'Namecheap API error: Edit permission for domain is not supported' });

    const result = await runService(brandConfig(), { cloudflare: fakeCloudflare(zone), namecheap });

    assertRefusedAlone(result, 'nameservers', /Edit permission for domain is not supported/);
    assert.strictEqual(namecheap.mutations().length, 1);
  });

  test('nameservers: an answer of Namecheap that says nothing was updated fails the step', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const answer = (inner) => `<?xml version="1.0" encoding="utf-8"?><ApiResponse Status="OK"><Errors /><CommandResponse>${inner}</CommandResponse></ApiResponse>`;
    t.mock.method(global, 'fetch', async (url) => {
      if (String(url).includes('ipify')) return { json: async () => ({ ip: CLIENT_IP }) };
      const xml = new URL(url).searchParams.get('Command') === 'namecheap.domains.dns.getList'
        ? answer(`<DomainDNSGetListResult Domain="${DOMAIN}" IsUsingOurDNS="true"><Nameserver>dns1.registrar-servers.com</Nameserver></DomainDNSGetListResult>`)
        : answer(`<DomainDNSSetCustomResult Domain="${DOMAIN}" Updated="false" />`);
      return { text: async () => xml };
    });
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };

    const result = await runService(brandConfig(), {
      cloudflare: fakeCloudflare(zone), namecheap: new NamecheapAPI({ username: 'fixture-user', apiKey: 'fixture-key' }),
    });

    assertRefusedAlone(result, 'nameservers', /\S/);
  });

  test('domain: multi-part TLDs split correctly via psl (omega-manager popped one label)', async () => {
    const zone = { id: 'zone-uk', name: 'mybrand.co.uk', status: 'pending', name_servers: CF_NS };
    const namecheap = fakeNamecheap({ current: [] });

    const result = await runService(brandConfig({ url: 'https://mybrand.co.uk' }), {
      cloudflare: fakeCloudflare(zone),
      namecheap,
    });

    assert.strictEqual(result.status, 'success');
    // Namecheap wants SLD "mybrand" + TLD "co.uk" — NOT "mybrand.co" + "uk"
    assert.deepStrictEqual(namecheap.calls[0], { method: 'getDns', sld: 'mybrand', tld: 'co.uk' });
    assert.deepStrictEqual(namecheap.mutations()[0].sld, 'mybrand');
    assert.deepStrictEqual(namecheap.mutations()[0].tld, 'co.uk');
  });

  test('domain: domain not in the Namecheap account warns instead of failing', async () => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    const namecheap = fakeNamecheap({ getDnsError: 'Domain not found in this account' });

    const result = await runService(brandConfig(), {
      cloudflare: fakeCloudflare(zone),
      namecheap,
    });

    assert.strictEqual(result.status, 'warned');
    assert.match(result.output.nameservers.error, /not found/);
    assert.strictEqual(namecheap.mutations().length, 0);
  });

  // ─── The IP-whitelist walkthrough ─────────────────────────────────────
  test('domain: the client tags a whitelist rejection with its code and the caller IP', async (t) => {
    t.mock.method(global, 'fetch', async (url) => (String(url).includes('ipify')
      ? { json: async () => ({ ip: CLIENT_IP }) }
      : { text: async () => '<?xml version="1.0" encoding="utf-8"?><ApiResponse Status="ERROR"><Errors><Error Number="1011102">API Key is invalid or API access has not been enabled</Error></Errors></ApiResponse>' }));

    const api = new NamecheapAPI({ username: 'fixture-user', apiKey: 'fixture-key' });
    const error = await api.getDns('fixture-brand', 'test').then(() => null, (e) => e);

    assert.ok(error, 'a Status="ERROR" response throws');
    assert.strictEqual(error.namecheapCode, '1011102');
    assert.strictEqual(error.clientIp, CLIENT_IP, 'the walkthrough gets the IP to whitelist off the error');
    assert.strictEqual(isWhitelistError(error), true);
    // Every other API failure stays on the plain warn path
    assert.strictEqual(isWhitelistError(new Error('Namecheap API error: Domain not found')), false);
  });

  test('domain: a whitelist rejection opens the API access page with the IP and rechecks until it passes', async (t) => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    // Refused twice: the first read AND the walkthrough's first recheck, so the
    // loop has to run a second recheck before it passes
    const namecheap = fakeNamecheap({ current: ['dns1.registrar-servers.com'], rejections: 2 });
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig(), { cloudflare: fakeCloudflare(zone), namecheap });

      await waitForOutput(tty.streams, `Add ${CLIENT_IP} under "Whitelisted IPs"`);
      await tty.answer('Press Enter to open the Namecheap API access page', '\r');
      await tty.answer('(enter)=check now, (s)=skip', '\r');
      const result = await run;

      assert.strictEqual(result.status, 'success', 'the recheck passed, so the walk finished the registrar write');
      assert.deepStrictEqual(opened, [API_ACCESS_URL], 'the apiaccess ROOT page, never a deep link');
      assert.ok(namecheap.calls.filter((c) => c.method === 'getDns').length >= 3, 'the refused read was rechecked in a loop');
      assert.deepStrictEqual(namecheap.mutations()[0].nameservers, CF_NS_SORTED);
    } finally {
      tty.close();
    }
  });

  test('domain: a recheck that fails for a NEW reason reports THAT error, not the stale whitelist one', async (t) => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    // The whitelist stops the first read; by the recheck the IP is on the list
    // and Namecheap answers with the real problem — the domain isn't in the account
    const namecheap = fakeNamecheap({ rejections: 1, getDnsError: 'Namecheap API error: Domain not found' });
    t.mock.method(opener, 'openExternal', async () => true);
    const tty = openTtyPrompt();

    try {
      const lines = captureConsole(t);
      const run = runService(brandConfig(), { cloudflare: fakeCloudflare(zone), namecheap });

      await tty.answer('Press Enter to open the Namecheap API access page', '\r');
      const result = await run;
      const printed = stripVTControlCharacters(lines.join('\n'));

      assert.match(printed, /Domain not found/, 'the recheck error is printed, never swallowed');
      assert.match(printed, /not purchased\?/, 'the non-whitelist hint is reachable on this branch');
      assert.strictEqual(result.status, 'warned');
      assert.match(result.output.nameservers.error, /Domain not found/);
      assert.doesNotMatch(result.output.nameservers.error, /API access has not been enabled/, 'the pre-walk whitelist message is stale here');
      assert.strictEqual(namecheap.mutations().length, 0);
    } finally {
      tty.close();
    }
  });

  test('domain: declining the whitelist walkthrough warns and continues', async (t) => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    const namecheap = fakeNamecheap({ rejections: Infinity });
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig(), { cloudflare: fakeCloudflare(zone), namecheap });

      await tty.answer('Press Enter to open the Namecheap API access page', '\r');
      await tty.answer('(enter)=check now, (s)=skip', 's');
      const result = await run;

      assert.strictEqual(result.status, 'warned');
      assert.match(result.output.nameservers.error, /API access has not been enabled/);
      assert.strictEqual(namecheap.mutations().length, 0);
    } finally {
      tty.close();
    }
  });

  test('domain: a whitelist rejection on a non-interactive run warns and continues, never prompting', async (t) => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    const namecheap = fakeNamecheap({ rejections: Infinity });
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });

    const result = await runService(brandConfig(), { cloudflare: fakeCloudflare(zone), namecheap });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(operationsOf(result.warned), ['nameservers']);
    assert.match(result.warned[0].reason, /could not read the nameservers at Namecheap.*finish it with npx omega manage --service=domain$/);
    assert.match(result.output.nameservers.error, /API access has not been enabled/);
    assert.deepStrictEqual(opened, [], 'no browser, no poll, so the run warns and continues');
    assert.strictEqual(namecheap.calls.length, 1, 'the refused read is never retried without a TTY');
  });

  test('domain: an accepted API call never opens the whitelist walkthrough', async (t) => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'active', name_servers: CF_NS };
    const namecheap = fakeNamecheap({ current: [...CF_NS] });
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const result = await runService(brandConfig(), { cloudflare: fakeCloudflare(zone), namecheap });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(opened, []);
    } finally {
      tty.close();
    }
  });

  test('domain: dry-run reports the planned update with zero mutations', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    const namecheap = fakeNamecheap({ current: ['dns1.registrar-servers.com'] });

    const result = await runService(brandConfig(), {
      cloudflare: fakeCloudflare(zone),
      namecheap,
      options: { dryRun: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(ended(result), ['planned']);
    assert.deepStrictEqual(unsaid(result, lines), []);
    const printed = lines.join('\n');
    assert.deepStrictEqual(CF_NS.filter((nameserver) => !printed.includes(nameserver)), [], printed);
    assert.strictEqual(namecheap.mutations().length, 0);
  });

  // ─── Manual registrars ───────────────────────────────────────────────────────
  test('domain: manual provider with an active zone is already converged', async () => {
    const zone = { id: 'zone-1', name: DOMAIN, status: 'active', name_servers: CF_NS };

    const result = await runService(brandConfig({ provider: 'squarespace' }), {
      cloudflare: fakeCloudflare(zone),
    });

    assert.strictEqual(result.status, 'success');
  });

  test('domain: manual provider with a pending zone warns with the values to set', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const zone = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };

    const result = await runService(brandConfig({ provider: 'squarespace' }), {
      cloudflare: fakeCloudflare(zone),
    });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    const printed = lines.join('\n');
    assert.deepStrictEqual(CF_NS.filter((nameserver) => !printed.includes(nameserver)), [], printed);
  });

  // ─── Zone edge cases ─────────────────────────────────────────────────────────
  test('domain: no Cloudflare zone yet warns and touches nothing', async () => {
    const namecheap = fakeNamecheap();

    const result = await runService(brandConfig(), {
      cloudflare: fakeCloudflare(null),
      namecheap,
    });

    assert.strictEqual(result.status, 'warned');
    assert.match(result.output.nameservers.note, /no Cloudflare zone/);
    assert.match(result.warned[0].reason, /no Cloudflare zone.*finish it with npx omega manage --service=domain$/);
    assert.strictEqual(namecheap.calls.length, 0);
  });

  // the edge service creates the zone earlier in the SAME walk, so a bare
  // zone here is seconds-old — the registrar write waits for Cloudflare to
  // assign the nameservers instead of leaving it to a second run.
  test('domain: a zone still assigning nameservers is waited out and set in the SAME walk', async () => {
    const assigned = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
    const cloudflare = fakeCloudflare([BARE_ZONE, BARE_ZONE, assigned]);
    const namecheap = fakeNamecheap({ current: ['dns1.registrar-servers.com'] });

    const tty = openTtyPrompt();
    try {
      const run = runService(brandConfig(), { cloudflare, namecheap });

      await tty.answer('(enter)=check now, (s)=skip', '\r');
      const result = await run;

      assert.strictEqual(result.status, 'success', 'the walk finished the registrar write — no rerun owed');
      assert.ok(cloudflare.lookups.length >= 3, 'the zone was re-read on a later tick');
      assert.deepStrictEqual(namecheap.mutations()[0].nameservers, CF_NS_SORTED);
    } finally {
      tty.close();
    }
  });

  test('domain: with no terminal, a zone that has its nameservers at the third look is set in the same run', async (t) => {
    const cloudflare = fakeCloudflare([BARE_ZONE, BARE_ZONE, { ...BARE_ZONE, status: 'pending', name_servers: CF_NS }]);
    const namecheap = fakeNamecheap({ current: ['dns1.registrar-servers.com'] });

    const result = await throughWaits(t, () => runService(brandConfig(), { cloudflare, namecheap }));

    assert.strictEqual(result.status, 'success', JSON.stringify(result.warned));
    assert.deepStrictEqual(namecheap.mutations().map(({ nameservers }) => nameservers), [CF_NS_SORTED]);
  });

  /** A run that ended with no nameservers to set: it warns with what is missing and the command that finishes it. */
  function assertUnassigned(result, namecheap) {
    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(operationsOf(result.warned), ['nameservers']);
    assert.match(result.warned[0].reason, /nameservers.*finish it with npx omega manage --service=domain$/);
    assert.strictEqual(namecheap.calls.length, 0);
  }

  test('domain: skipping the nameserver wait warns with the command that finishes it', async (t) => {
    const namecheap = fakeNamecheap();
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = runService(brandConfig(), { cloudflare: fakeCloudflare(BARE_ZONE), namecheap });
    await tty.answer('(enter)=check now, (s)=skip', 's');

    assertUnassigned(await run, namecheap);
  });

  test('domain: a zone that never gets its nameservers ends the wait, warns and touches nothing', async (t) => {
    const namecheap = fakeNamecheap();
    const cloudflare = fakeCloudflare(BARE_ZONE);

    assertUnassigned(await throughWaits(t, () => runService(brandConfig(), { cloudflare, namecheap })), namecheap);

    assert.ok(cloudflare.lookups.length > 2, 'Cloudflare was asked again and again');
  });

  // ─── The wait for the zone ───────────────────────────────────────────────────
  const PENDING = { id: 'zone-1', name: DOMAIN, status: 'pending', name_servers: CF_NS };
  const ACTIVE = { ...PENDING, status: 'active' };

  for (const [what, current, writes] of [['this run set', ['dns1.registrar-servers.com'], 1], ['an earlier run set', CF_NS, 0]]) {
    test(`nameservers: with those ${what}, a zone Cloudflare calls active at the third look ends the step well, and its check is asked for once`, async (t) => {
      captureConsole(t);
      const cloudflare = fakeCloudflare([PENDING, PENDING, PENDING, ACTIVE], { check: async () => ({}) });
      const namecheap = fakeNamecheap({ current });

      const result = await throughWaits(t, () => runService(brandConfig(), { cloudflare, namecheap }));

      assert.strictEqual(result.status, 'success', JSON.stringify(result.warned));
      assert.strictEqual(namecheap.mutations().length, writes);
      assert.strictEqual(cloudflare.lookups.length, 4);
      assert.deepStrictEqual(cloudflare.asked, ['zone-1']);
    });
  }

  test('the Cloudflare client asks for that check of the one zone, under its own address', async (t) => {
    const { mock } = t.mock.method(global, 'fetch', async () => Response.json({ success: true, result: { id: 'zone-1' } }));

    await new CloudflareAPI({ apiToken: 'cf-made-up' }).checkActivation('zone-1');

    assert.deepStrictEqual(mock.calls.map(({ arguments: [url, { method }] }) => `${method} ${url}`), ['PUT https://api.cloudflare.com/client/v4/zones/zone-1/activation_check']);
  });

  test('nameservers: a check Cloudflare refuses, as a free zone\'s second one in an hour, is no failure', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const cloudflare = fakeCloudflare([PENDING, PENDING, ACTIVE], { check: async () => forbidden() });

    const result = await throughWaits(t, () => runService(brandConfig(), { cloudflare, namecheap: fakeNamecheap() }));

    assert.strictEqual(result.status, 'success', JSON.stringify(result.failed ?? result.warned));
  });

  test('nameservers: `s` at the wait for the zone ends it at once, in a warning with the command that finishes it', async (t) => {
    captureConsole(t);
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = runService(brandConfig(), { cloudflare: fakeCloudflare(PENDING, { check: async () => ({}) }), namecheap: fakeNamecheap() });
    await tty.answer('(enter)=check now, (s)=skip', 's');
    const result = await run;

    assert.deepStrictEqual(ended(result), ['made'], 'the nameservers are set');
    assert.deepStrictEqual(operationsOf(result.warned), ['nameservers']);
    assert.match(result.warned[0].reason, /finish it with npx omega manage --service=domain$/);
  });
});
