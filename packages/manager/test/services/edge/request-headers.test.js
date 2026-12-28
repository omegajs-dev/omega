/**
 * The edge service's `rules-request-headers` step: one rule in the brand's zone that sets the
 * brand's key and the visitor's address on each request to `api.<domain>`, and the same key in
 * the brand's `.env`. Every other rule of that list stays, and the key is told nowhere.
 *
 * Each run is the real service with this step alone, over the recording stand-in for
 * Cloudflare, with a server on this machine as the live backend.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, applyEnv, ownEnv, captureConsole } = require('@omega.js/devkit/test');
const { envFileValues } = require('@omega.js/config');

const { OPERATIONS } = require('../../../src/config.js');
const { ended, wordsAfter, operationsOf, assertRefusedAlone } = require('../../lib/changes.js');
const { makeBrandRoot } = require('../../lib/config-fixture.js');
const { DOMAIN, ZONE, brandConfig, fakeApi, requestRules, runService, apiError, forbidden } = require('../../lib/edge-fixture.js');
const { liveSite } = require('../../lib/live-site.js');

// Tests must never see a real key from the shell environment
applyEnv({ CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined, OMEGA_ADMIN_KEY: undefined });

const STEP = 'rules-request-headers';
const ADMIN_KEY = 'made-up-admin-key';
const API = `api.${DOMAIN}`;
const SUB = `app.${DOMAIN}`;
const HEALTH = `https://${API}/omega/health`;
// The same route at the address Google gives the brand's function
const DIRECT = 'https://us-central1-fixture-live.cloudfunctions.net/omega_api/omega/health';
const WAITS = 'The live backend is older than this rule: run npx omega deploy --target=backend, then npx omega manage';

// What a live backend answers an admin who asks how it is: one that knows of the key, and one older than it
const KNOWS = { status: 200, body: { status: 'healthy', edgeKey: 'none' } };
const OLDER = { status: 200, body: { status: 'healthy' } };

// A host with no DNS record yet, whose lookup would leave this machine: what `fetch` throws for one
const NO_ADDRESS = 'no address';
const nobodyThere = async (url) => {
  const cause = Object.assign(new Error(`getaddrinfo ENOTFOUND ${new URL(url).host}`), { code: 'ENOTFOUND' });
  throw new TypeError('fetch failed', { cause });
};

/** The rule of one API host with this key, as the step writes it. */
const ruleOf = (host, key) => ({
  description: `omega: key of ${host}`,
  expression: `(http.host eq "${host}")`,
  action: 'rewrite',
  action_parameters: {
    headers: {
      'omega-edge-key': { operation: 'set', value: key },
      'omega-visitor-ip': { operation: 'set', expression: 'to_string(ip.src)' },
    },
  },
  enabled: true,
});

/** A rule as the zone holds it, which gave it an id. */
const standing = (id, rule) => ({ ...rule, id });

// Two rules somebody made in the dashboard, one of them with no name
const OFFICE = standing('hand-1', {
  description: 'Office: mark its requests', expression: '(ip.src in {192.0.2.0/24})', action: 'rewrite', enabled: false,
  action_parameters: { headers: { 'x-office': { operation: 'set', value: 'made-up-office-mark' } } },
});
const NAMELESS = standing('hand-2', {
  expression: '(http.request.uri.path eq "/old")', action: 'rewrite', enabled: true,
  action_parameters: { headers: { 'x-old': { operation: 'remove' } } },
});

const keyIn = (rule) => rule?.action_parameters.headers['omega-edge-key'].value;

/** A rule's own fields, without what the zone adds to it. */
const written = ({ description, expression, action, action_parameters, enabled }) => ({ description, expression, action, action_parameters, enabled });

/**
 * The step for one brand with a backend on a live project.
 * @param {import('node:test').TestContext} t - The case the live backend answers for
 * @param {object} [options] - `domain`, the brand's own; `zone`, its request rules (`requestRules`); `records`, its
 *   DNS records; `key`, the edge key its `.env` holds; `live`, what its live backend answers, as `liveSite` takes
 *   it, and `direct`, at the function's own address, where nobody answers by default; `refuse`, as `fakeApi`
 *   takes it; and `dryRun`
 * @returns {Promise<object>} `run`, which starts it once with the `.env` as it stands then; `api`, the calls to
 *   Cloudflare; `asked`, the requests to the backend; `key`, what the `.env` holds; `envFile`, its text; and `root`
 */
async function stepWorld(t, { domain = DOMAIN, zone = requestRules(null), records = [], key, live = KNOWS, direct, refuse, dryRun = false } = {}) {
  const config = brandConfig(`https://${domain}`);
  config.targets.backend = { type: 'backend' };
  config.cloud = { provider: 'firebase', config: { projectId: 'fixture-live' } };

  const root = makeBrandRoot(`{ brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://${domain}' } }\n`);
  const file = path.join(root, '.env');
  fs.writeFileSync(file, `OMEGA_ADMIN_KEY="${ADMIN_KEY}"\n${key ? `OMEGA_EDGE_KEY="${key}"\n` : ''}`);
  const envFile = () => fs.readFileSync(file, 'utf8');

  const api = fakeApi({ zones: [ZONE], refuse, responses: { ...zone.responses, 'GET /zones/zone-1/dns_records': records } });
  const fetch = live === NO_ADDRESS ? nobodyThere : await liveSite(t, { [`https://api.${domain}/omega/health`]: live, ...(direct && { [DIRECT]: direct }) });
  const operations = OPERATIONS.edge.filter(({ name }) => name === STEP);

  return {
    root,
    api,
    asked: fetch.requests,
    envFile,
    key: () => envFileValues(envFile()).OMEGA_EDGE_KEY,
    run: () => runService(config, api, { env: ownEnv(envFileValues(envFile())), fetch, dryRun }, root, operations, { foreignMx: [] }),
  };
}

describe('edge-request-headers', () => {
  test('a zone with no such rule gets one, the brand\'s .env the same key, and a second run writes nothing', async (t) => {
    const zone = requestRules(null);
    const { api, key, envFile, run } = await stepWorld(t, { zone });

    const first = await run();

    assert.strictEqual(first.status, 'success', first.error);
    assert.match(String(key()), /^[\w-]{43}$/, '32 bytes in base64url');
    assert.deepStrictEqual((zone.rules() || []).map(written), [ruleOf(API, key())]);

    const writes = api.mutations().length;
    const kept = envFile();
    const second = await run();

    assert.strictEqual(second.status, 'success', second.error);
    assert.strictEqual(api.mutations().length, writes);
    assert.strictEqual(envFile(), kept);
  });

  test('two rules made by hand and one of another brand stay as they are, in their order, and ours is the last', async (t) => {
    const others = [OFFICE, standing('other-1', ruleOf('api.shop.fixture-brand.test', 'the-key-of-another')), NAMELESS];
    const zone = requestRules(others);
    const { key, run } = await stepWorld(t, { zone });

    await run();

    const rules = zone.rules();
    assert.deepStrictEqual(rules.slice(0, 3), others);
    assert.deepStrictEqual(rules.slice(3).map(written), [ruleOf(API, key())]);
  });

  test('ours goes behind a rule that was made after it', async (t) => {
    const ours = standing('ours-1', ruleOf(API, 'the-key'));
    const zone = requestRules([ours, OFFICE]);
    const { run } = await stepWorld(t, { zone, key: 'the-key' });

    await run();

    assert.deepStrictEqual(zone.rules(), [OFFICE, ours]);
  });

  for (const [line, first] of [['the-new-key', 'the-new-key'], ['the-new-key,the-old-key', 'the-new-key']]) {
    test(`with "${line}" in .env our rule holds the first value, under its id`, async (t) => {
      const zone = requestRules([OFFICE, standing('ours-1', ruleOf(API, 'the-old-key'))]);
      const { key, run } = await stepWorld(t, { zone, key: line });

      await run();

      assert.deepStrictEqual(zone.rules(), [OFFICE, standing('ours-1', ruleOf(API, first))]);
      assert.strictEqual(key(), line, 'the .env stays as it was written');
    });
  }

  /** What a backend that holds these keys answers an admin: whether the request brought one of them. */
  const holding = (...keys) => ({ headers }) => ({ status: 200, body: { status: 'healthy', edgeKey: keys.includes(headers['omega-edge-key']) ? 'valid' : 'missing' } });

  for (const { which, direct, tells, calls } of [
    { which: 'a live backend that holds the old one alone', direct: holding('the-old-key'), tells: 1, calls: [HEALTH, DIRECT] },
    { which: 'a live backend that holds both', direct: holding('the-new-key', 'the-old-key'), tells: 0, calls: [HEALTH, DIRECT] },
    { which: 'a live backend that answers only at the brand\'s address', direct: 404, tells: 1, calls: [HEALTH, DIRECT, HEALTH] },
  ]) {
    test(`after a new first value the step tells of the deploy ${which} ${tells ? 'still needs' : 'has had'}`, async (t) => {
      const lines = captureConsole(t);
      const zone = requestRules([standing('ours-1', ruleOf(API, 'the-old-key'))]);
      const { asked, run } = await stepWorld(t, { zone, key: 'the-new-key,the-old-key', live: holding('the-old-key'), direct });

      await run();

      assert.strictEqual(keyIn(zone.rules()[0]), 'the-new-key');
      assert.strictEqual(lines.filter((line) => line.includes('npx omega deploy --target=backend')).length, tells, lines.join('\n'));
      assert.deepStrictEqual(asked.map(({ url }) => url), calls);
      assert.strictEqual(asked[1].headers['omega-edge-key'], 'the-new-key', 'it is asked about the new one');
    });
  }

  test('an .env with no key takes the one our rule holds, and nothing is written at Cloudflare', async (t) => {
    const zone = requestRules([OFFICE, standing('ours-1', ruleOf(API, 'the-key'))]);
    const { api, key, run } = await stepWorld(t, { zone });

    const result = await run();

    assert.strictEqual(result.status, 'success', result.error);
    assert.strictEqual(key(), 'the-key');
    assert.deepStrictEqual(api.mutations(), []);
  });

  test('a live backend that names no edgeKey is older: nothing is written, and the step says what to run', async (t) => {
    const { api, asked, key, run } = await stepWorld(t, { live: OLDER });

    const result = await run();

    assert.strictEqual(result.status, 'warned', result.error);
    assert.deepStrictEqual(result.warned, [{ operation: STEP, reason: WAITS }]);
    assert.deepStrictEqual([api.mutations(), key()], [[], undefined]);
    assert.ok(asked.some(({ headers }) => headers['omega-admin-key'] === ADMIN_KEY), 'it asked as an admin');
  });

  for (const [what, live] of [['answers 404', 404], ['has no address yet', NO_ADDRESS]]) {
    test(`a backend that ${what} is not live, so the rule is made`, async (t) => {
      const zone = requestRules(null);
      const { key, run } = await stepWorld(t, { zone, live });

      const result = await run();

      assert.strictEqual(result.status, 'success', result.error);
      assert.deepStrictEqual((zone.rules() || []).map(written), [ruleOf(API, key())]);
    });
  }

  test('a live backend that answers 503 tells nothing: no rule and no key, and a line names the answer', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const { api, asked, key, run } = await stepWorld(t, { live: 503 });

    await run();

    assert.ok(asked.length > 0, 'it was asked');
    assert.deepStrictEqual([api.mutations(), key()], [[], undefined]);
    assert.ok(lines.some((line) => line.includes('503')), lines.join('\n'));
  });

  test('a brand on a subdomain has its rule in the parent\'s zone when its API is behind Cloudflare, and none when it is not', async (t) => {
    const lines = captureConsole(t);
    const record = { id: 'r1', type: 'CNAME', name: `api.${SUB}`, content: 'fixture-live.web.app' };
    const parents = standing('parent-1', ruleOf(API, 'the-parents-key'));

    const bare = await stepWorld(t, { domain: SUB, zone: requestRules([parents]), records: [{ ...record, proxied: false }] });
    const left = await bare.run();
    assert.strictEqual(left.status, 'success', left.error);
    assert.deepStrictEqual([bare.api.mutations(), bare.key()], [[], undefined], 'a record that is DNS alone');
    assert.strictEqual(lines.splice(0).filter((line) => line.includes(record.name)).length, 1, 'one line says why');

    const zone = requestRules([parents]);
    const behind = await stepWorld(t, { domain: SUB, zone, records: [{ ...record, proxied: true }] });
    await behind.run();
    const [kept, ours] = zone.rules();
    assert.deepStrictEqual(kept, parents);
    assert.deepStrictEqual(ours && written(ours), ruleOf(`api.${SUB}`, behind.key()));

    const parent = await stepWorld(t, { zone, key: 'the-parents-key' });
    await parent.run();
    const after = zone.rules().toSorted((one, other) => one.id.localeCompare(other.id));
    assert.deepStrictEqual(after, [ours, parents], 'the parent\'s own walk leaves both');
  });

  test('the rules of a parent brand and of a subdomain brand stand in either order, and neither brand\'s run writes', async (t) => {
    const parents = standing('parent-1', ruleOf(API, 'the-parents-key'));
    const subs = standing('sub-1', ruleOf(`api.${SUB}`, 'the-subs-key'));
    const brands = {
      parent: { key: 'the-parents-key' },
      subdomain: { domain: SUB, key: 'the-subs-key', records: [{ id: 'r1', type: 'CNAME', name: `api.${SUB}`, content: 'fixture-live.web.app', proxied: true }] },
    };

    for (const order of [[parents, subs], [subs, parents]]) {
      for (const [which, brand] of Object.entries(brands)) {
        const zone = requestRules(order);
        const { api, run } = await stepWorld(t, { ...brand, zone });

        const result = await run();

        const where = `the ${which}'s run over ${order.map(({ id }) => id).join(', ')}`;
        assert.strictEqual(result.status, 'success', `${where}: ${result.error}`);
        assert.deepStrictEqual(api.mutations(), [], where);
        assert.deepStrictEqual(zone.rules(), order, where);
      }
    }
  });

  test('a write Cloudflare refuses fails the step, and .env gets no key', async (t) => {
    const { api, key, run } = await stepWorld(t, { refuse: forbidden });

    const result = await run();

    assert.strictEqual(api.mutations().length, 1, 'the write was sent');
    assertRefusedAlone(result, STEP, /CLOUDFLARE_TOKEN is missing the permission "Zone > Transform Rules > Edit"/);
    assert.strictEqual(key(), undefined);
  });

  test('a dry run plans the rule and the key, and writes neither', async (t) => {
    const lines = captureConsole(t);
    const { api, envFile, run } = await stepWorld(t, { dryRun: true });
    const before = envFile();

    const result = await run();

    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(envFile(), before);
    assert.deepStrictEqual([...new Set(operationsOf(result.changes))], [STEP]);
    assert.deepStrictEqual([...new Set(ended(result))], ['planned']);
    const planned = wordsAfter('Dry run: would ', lines);
    assert.ok(planned.some((words) => words.includes('OMEGA_EDGE_KEY')), planned.join('\n'));
  });
});

describe('what the step keeps and prints of the rules it reads', () => {
  const ANOTHER = standing('other-1', ruleOf('api.shop.fixture-brand.test', 'the-key-of-another'));

  test('its read on disk names each header of each rule, a hand-made one\'s too, and holds the value of none', async (t) => {
    const { root, run } = await stepWorld(t, { zone: requestRules([OFFICE, ANOTHER, NAMELESS, standing('ours-1', ruleOf(API, 'the-key'))]), key: 'the-key' });

    await run();

    const kept = fs.readFileSync(path.join(root, '.omega', 'cache', 'cloudflare', `${STEP}.json`), 'utf8');
    assert.deepStrictEqual(['made-up-office-mark', 'the-key-of-another', 'the-key'].filter((value) => kept.includes(value)), []);
    assert.deepStrictEqual(['x-office', 'x-old', 'omega-edge-key', 'omega-visitor-ip'].filter((name) => !kept.includes(name)), []);
  });

  test('a refusal of Cloudflare that quotes another brand\'s key is told with *** in its place', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const refuse = ({ body }) => {
      throw apiError([{ code: 20020, message: `not a valid header value: ${keyIn(body.rules[0])}` }], 400);
    };
    const { api, run } = await stepWorld(t, { zone: requestRules([ANOTHER]), refuse });

    const result = await run();

    assert.strictEqual(keyIn(api.mutations()[0]?.body.rules[0]), 'the-key-of-another', 'Cloudflare was sent the whole list');
    assert.ok(result.failed[0].reason.includes('not a valid header value: ***'), 'the reason of the summary');
    assert.deepStrictEqual([...lines, JSON.stringify(result)].filter((text) => text.includes('the-key-of-another')), []);
  });
});

describe('the key is told nowhere but in the rule and in .env', () => {
  const ours = () => requestRules([OFFICE, standing('ours-1', ruleOf(API, 'made-up-old-key'))]);
  // Cloudflare quotes what it was sent
  const quoting = ({ body }) => {
    throw apiError([{ code: 20020, message: `not a valid header value: ${keyIn(body.rules.at(-1))}` }], 400);
  };

  const RUNS = {
    'that makes it': {},
    'that changes the rule': { zone: ours, key: 'made-up-new-key,made-up-old-key' },
    'that takes it from the rule': { zone: ours },
    'that Cloudflare refuses, quoting it': { refuse: quoting },
    'that waits for a newer backend': { zone: ours, key: 'made-up-new-key', live: OLDER },
    'that only plans': { zone: ours, key: 'made-up-new-key', dryRun: true },
  };

  for (const [which, { zone = () => requestRules(null), ...world }] of Object.entries(RUNS)) {
    test(`a run ${which}: it is on no line, in no error, in no recorded change and in no other file`, async (t) => {
      const lines = captureConsole(t, ['log', 'info', 'warn', 'error']);
      const held = zone();
      const standingBefore = held.rules() || [];
      const { root, api, asked, key, run } = await stepWorld(t, { ...world, zone: held });

      const result = await run();

      assert.ok(api.calls.length + asked.length > 0, 'the step did its work');
      const sent = api.mutations().flatMap(({ body }) => body.rules);
      const inRules = [...standingBefore, ...sent].map((rule) => rule.action_parameters.headers['omega-edge-key']?.value);
      const keys = [...(world.key?.split(',') || []), key(), ...inRules].filter(Boolean);
      assert.notDeepStrictEqual(keys, [], 'the run had a key to tell');

      const files = fs.readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name !== '.env')
        .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8'));
      const told = [...lines, JSON.stringify(result), ...files];
      assert.deepStrictEqual(told.filter((text) => keys.some((one) => text.includes(one))), []);
    });
  }
});
