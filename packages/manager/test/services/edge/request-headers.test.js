/**
 * The edge service's `rules-request-headers` step: one rule in the brand's zone that sets the
 * brand's key and the visitor's address on each request to `api.<domain>`, and the same key in
 * the brand's `.env`. Every other rule of that list stays, and the key is told nowhere.
 *
 * Each run is the real service with this step alone, over the recording stand-in for
 * Cloudflare, with a server on this machine as the live backend. A case about an order of
 * manage and deploy walks the cloud service's steps too (test/lib/edge-walk.js).
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { describe, test, applyEnv, ownEnv, captureConsole } = require('@omega.js/devkit/test');
const { envFileValues } = require('@omega.js/config');

const { OPERATIONS } = require('../../../src/config.js');
const { ended, wordsAfter, operationsOf, assertRefusedAlone } = require('../../lib/changes.js');
const { makeBrandRoot } = require('../../lib/config-fixture.js');
const { DOMAIN, ZONE, brandConfig, fakeApi, requestRules, runService, apiError, forbidden } = require('../../lib/edge-fixture.js');
const { DIRECT, ruleOf, apiRecord, nobodyThere, turnedAway, backendWith, olderBackend, edgeWalk } = require('../../lib/edge-walk.js');
const { liveSite } = require('../../lib/live-site.js');

// Tests must never see a real key from the shell environment
applyEnv({ CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined, OMEGA_ADMIN_KEY: undefined });

const STEP = 'rules-request-headers';
const ADMIN_KEY = 'made-up-admin-key';
const API = `api.${DOMAIN}`;
const SUB = `app.${DOMAIN}`;
const WAITS = 'The live backend is older than this rule: run npx omega deploy --target=backend, then npx omega manage';
const KEEPS = 'The live backend does not hold the first key of OMEGA_EDGE_KEY, so the rule keeps the one it has. For a new key, put it before the old one (OMEGA_EDGE_KEY="<new>,<old>"), deploy, then run npx omega manage. If another computer changed the key, copy its line';

// What a live backend answers an admin who asks how it is: one that takes no key yet, one that holds the key the
// request brought, one that turns the request away, and one older than the key
const KNOWS = backendWith('')();
const VALID = backendWith('its-key')('its-key');
const TURNED_AWAY = turnedAway(API);
const OLDER = olderBackend();
// Cloudflare's own refusal
const BLOCKED = { status: 403, body: 'error code: 1020' };

// A host with no DNS record yet
const NO_ADDRESS = 'no address';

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
 * @param {object} [options] - `domain`, the brand's own; `entry`, more of its backend's entry in its config; `ownFile`,
 *   the text of that backend's own config file, unset for no folder; `zone`, its request rules (`requestRules`); `records`, its
 *   DNS records, by default its API's behind Cloudflare; `key`, the edge key its `.env` holds; `live`, what its live
 *   backend answers, as `liveSite` takes it, and `direct`, at the function's own address, where nobody answers by
 *   default; `refuse`, as `fakeApi` takes it; and `dryRun`
 * @returns {Promise<object>} `run`, which starts it once with the `.env` as it stands then; `api`, the calls to
 *   Cloudflare; `asked`, the requests to the backend; `key`, what the `.env` holds; `envFile`, its text; and `root`
 */
async function stepWorld(t, { domain = DOMAIN, entry, ownFile, zone = requestRules(null), records = [apiRecord(domain, true)], key, live = KNOWS, direct, refuse, dryRun = false } = {}) {
  const config = brandConfig(`https://${domain}`);
  config.targets.backend = { type: 'backend', ...entry };
  config.cloud = { provider: 'firebase', config: { projectId: 'fixture-live' } };

  const root = makeBrandRoot(`{ brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://${domain}' }, targets: { backend: ${JSON.stringify(config.targets.backend)} } }\n`);
  if (ownFile) jetpack.write(path.join(root, 'targets', 'backend', 'config', 'omega.json5'), ownFile);
  const file = path.join(root, '.env');
  fs.writeFileSync(file, `OMEGA_ADMIN_KEY="${ADMIN_KEY}"\n${key ? `OMEGA_EDGE_KEY="${key}"\n` : ''}`);
  const envFile = () => fs.readFileSync(file, 'utf8');

  // The zone has a certificate for every name
  const api = fakeApi({ zones: [ZONE], refuse, responses: { ...zone.responses, 'GET /zones/zone-1/dns_records': records, 'GET /zones/zone-1/acm/total_tls': { enabled: true } } });
  const fetch = live === NO_ADDRESS ? nobodyThere : await liveSite(t, { [`https://api.${domain}/omega/health`]: live, ...(direct && { [DIRECT]: direct }) });
  const operations = OPERATIONS.edge.filter(({ name }) => name === STEP);

  return {
    root,
    api,
    asked: fetch.requests,
    envFile,
    key: () => envFileValues(envFile()).OMEGA_EDGE_KEY,
    run: () => runService(config, api, { env: ownEnv(envFileValues(envFile())), fetch, dryRun }, root, operations),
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

  /** The function's own address of a live backend that was deployed with this line of keys. */
  const deployedWith = (line) => ({ headers }) => backendWith(line)(headers['omega-edge-key'], API);

  // Behind a rule that sends a key of nobody, no visitor of a backend with a key is served
  for (const { which, live = TURNED_AWAY, line, tells } of [
    { which: 'turns everybody away and does not hold it', line: 'the-old-key', tells: 1 },
    { which: 'holds no key', live: KNOWS, line: '', tells: 1 },
    { which: 'turns everybody away and holds it', line: 'the-new-key,the-old-key', tells: 0 },
  ]) {
    test(`a live backend that ${which} gets the first value of .env in the rule, and the step tells of ${tells ? 'the deploy it needs' : 'no deploy'}`, async (t) => {
      const lines = captureConsole(t);
      const zone = requestRules([standing('ours-1', ruleOf(API, 'a-lost-key'))]);
      const { run } = await stepWorld(t, { zone, key: 'the-new-key,the-old-key', live, direct: deployedWith(line) });

      await run();

      assert.strictEqual(keyIn(zone.rules()[0]), 'the-new-key');
      assert.strictEqual(lines.filter((said) => said.includes('npx omega deploy --target=backend')).length, tells, lines.join('\n'));
    });
  }

  for (const [which, key, sent] of [
    ['a new key alone in .env, which no deploy took along', 'the-new-key', 'the-old-key'],
    ['another computer, whose .env has the key from before a change', 'the-old-key', 'the-new-key'],
  ]) {
    test(`${which}: a whole walk leaves the rule the key the live backend holds, warns once, and the API stays open`, async (t) => {
      const lines = captureConsole(t);
      const brand = await edgeWalk(t, { key, proxied: true, sent, live: backendWith(sent) });

      const warned = await brand.walk();

      assert.deepStrictEqual(warned, [{ operation: STEP, reason: KEEPS }]);
      assert.strictEqual(lines.filter((line) => line.includes(KEEPS)).length, 1, lines.join('\n'));
      assert.deepStrictEqual([brand.api.mutations(), brand.key()], [[], key]);
      assert.strictEqual(await brand.visitor(), 200);
    });
  }

  for (const [answer, direct] of [['a 503', 503], ['a 404', 404]]) {
    test(`with ${answer} at the function's own address nobody says whether the live backend holds a new key, so an open API keeps its rule, with one warning`, async (t) => {
      const brand = await edgeWalk(t, { key: 'the-new-key,the-old-key', proxied: true, sent: 'the-old-key', live: backendWith('the-old-key'), direct });

      const warned = await brand.walk(['edge']);

      assert.deepStrictEqual(operationsOf(warned), [STEP]);
      assert.ok(warned[0].reason, 'it says why');
      assert.deepStrictEqual(brand.api.mutations(), []);
      assert.strictEqual(await brand.visitor(), 200);
    });
  }

  test('a key changed by the book, the new one before the old one, then a deploy, then a manage, ends in the rule, and no step closes the API', async (t) => {
    const brand = await edgeWalk(t, { key: 'the-old-key', proxied: true, sent: 'the-old-key', live: backendWith('the-old-key') });

    brand.setKey('the-new-key,the-old-key');
    brand.deploy();
    assert.strictEqual(await brand.visitor(), 200, 'after the deploy');

    assert.deepStrictEqual(await brand.walk(), []);
    assert.strictEqual(brand.sent(), 'the-new-key');
    assert.strictEqual(await brand.visitor(), 200, 'after the manage');

    brand.setKey('the-new-key');
    brand.deploy();
    assert.strictEqual(await brand.visitor(), 200, 'after the old one went');
  });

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

  for (const [answer, live] of [['503', 503], ['403 of somebody else\'s', BLOCKED]]) {
    test(`a live backend that answers a ${answer} tells nothing: no rule and no key, and a line names the answer`, async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const { api, asked, key, run } = await stepWorld(t, { live });

      await run();

      assert.ok(asked.length > 0, 'it was asked');
      assert.deepStrictEqual([api.mutations(), key()], [[], undefined]);
      assert.ok(lines.some((line) => line.includes(answer.slice(0, 3))), lines.join('\n'));
    });
  }

  for (const [which, rules] of [['is gone', [OFFICE]], ['holds another key', [OFFICE, standing('ours-1', ruleOf(API, 'another-key'))]]]) {
    test(`a live backend that turns everybody away gets its rule back when the zone's ${which}`, async (t) => {
      const zone = requestRules(rules);
      const { key, run } = await stepWorld(t, { zone, key: 'the-key', live: TURNED_AWAY, direct: deployedWith('the-key') });

      const result = await run();

      assert.strictEqual(result.status, 'success', result.error);
      assert.deepStrictEqual(zone.rules().map(written), [OFFICE, ruleOf(API, 'the-key')].map(written));
      assert.strictEqual(key(), 'the-key');
    });
  }

  for (const [which, domain, records] of [
    ['has no DNS record', DOMAIN, []],
    ['has a record that is DNS alone', DOMAIN, [apiRecord(DOMAIN, false)]],
    ['is on a subdomain a certificate reaches, with a record that is DNS alone', SUB, [apiRecord(SUB, false)]],
  ]) {
    test(`a brand whose API ${which} gets no rule and no key, and one line says why`, async (t) => {
      const lines = captureConsole(t);
      const { api, key, run } = await stepWorld(t, { domain, records });

      const result = await run();

      assert.strictEqual(result.status, 'success', result.error);
      assert.deepStrictEqual([api.mutations(), key()], [[], undefined]);
      assert.strictEqual(lines.filter((line) => line.includes(`api.${domain}`)).length, 1, lines.join('\n'));
    });

    test(`a brand whose API ${which}, with a key in .env, is warned that its next deploy closes the API, and nothing is written`, async (t) => {
      const { api, envFile, run } = await stepWorld(t, { domain, records, key: 'the-key' });
      const before = envFile();

      const result = await run();

      assert.deepStrictEqual(result.warned, [{
        operation: STEP,
        reason: `OMEGA_EDGE_KEY is in .env, and the DNS record of api.${domain} is not behind Cloudflare: the next deploy would close the API to everybody. Run npx omega manage --service=cloud first`,
      }], result.error);
      assert.deepStrictEqual([api.mutations(), envFile()], [[], before]);
    });
  }

  // It turns nobody away, so no deploy of it closes the API
  const BY_OWN_FILE = { ownFile: "{ projectType: 'custom' }" };
  const DNS_ALONE = `No edge key: the DNS record of ${API} is not behind Cloudflare`;
  for (const [who, which, world, warned, words] of [
    ['a server by its own config file', 'a record that is DNS alone', { ...BY_OWN_FILE, records: [apiRecord(DOMAIN, false)] }, undefined, DNS_ALONE],
    ['a server by its own config file', 'a live backend older than the rule', { ...BY_OWN_FILE, live: OLDER }, [{ operation: STEP, reason: WAITS }], WAITS],
    ['a server the brand declares, whose folder is not made yet', 'a record that is DNS alone', { entry: { projectType: 'custom' }, records: [apiRecord(DOMAIN, false)] }, undefined, DNS_ALONE],
  ]) {
    test(`${who}, with a key in .env and ${which}, hears of no API that closes, and nothing is written`, async (t) => {
      const lines = captureConsole(t);
      const { api, envFile, run } = await stepWorld(t, { ...world, key: 'the-key' });
      const before = envFile();

      const result = await run();

      assert.deepStrictEqual(result.warned, warned, result.error);
      assert.strictEqual(lines.filter((line) => line.includes(words)).length, 1, lines.join('\n'));
      assert.deepStrictEqual([api.mutations(), envFile()], [[], before]);
    });
  }

  test('with a key in .env and a zone that is still pending, the one warning says that the nameservers are not at Cloudflare yet', async (t) => {
    const brand = await edgeWalk(t, { key: 'the-key', proxied: true, sent: 'the-key', zone: { status: 'pending' }, live: backendWith('') });

    const warned = await brand.walk();

    assert.deepStrictEqual(operationsOf(warned), [STEP]);
    assert.match(warned[0].reason, /nameservers/);
  });

  test('a brand on a subdomain has its rule in the parent\'s zone, beside the parent\'s own', async (t) => {
    const parents = standing('parent-1', ruleOf(API, 'the-parents-key'));

    const zone = requestRules([parents]);
    const behind = await stepWorld(t, { domain: SUB, zone });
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
      subdomain: { domain: SUB, key: 'the-subs-key' },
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
    'that keeps the rule of an open API': { zone: ours, key: 'made-up-new-key', live: VALID, direct: TURNED_AWAY },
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
