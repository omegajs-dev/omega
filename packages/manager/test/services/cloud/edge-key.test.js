/**
 * The cloud service's `edge-key` step, which runs the edge service's step of the key once more,
 * right after `hosting` put the brand's API behind Cloudflare. So one walk ends with the rule and
 * the key, whatever it began with, and the deploy after it leaves the API open.
 *
 * Each case walks the real steps of both services over a zone in memory (test/lib/edge-walk.js).
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, captureConsole } = require('@omega.js/devkit/test');

const { operationsOf } = require('../../lib/changes.js');
const { DOMAIN } = require('../../lib/edge-fixture.js');
const { backendWith, olderBackend, edgeWalk } = require('../../lib/edge-walk.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined, OMEGA_ADMIN_KEY: undefined });

const EDGE_STEP = 'rules-request-headers';
const SUB = `app.${DOMAIN}`;

describe('edge-key', () => {
  test('the walk that puts a new brand\'s API behind Cloudflare makes the rule and the key as well, and the next one writes nothing and says nothing of them here', async (t) => {
    const lines = captureConsole(t);
    const brand = await edgeWalk(t, { proxied: false });

    assert.deepStrictEqual(await brand.walk(), []);

    assert.ok(brand.key(), 'the .env holds a key');
    assert.strictEqual(brand.sent(), brand.key());
    brand.deploy();
    assert.strictEqual(await brand.visitor(), 200, 'after its first deploy');

    const writes = brand.api.mutations().length;
    const kept = brand.envFile();
    lines.length = 0;

    assert.deepStrictEqual(await brand.walk(), []);

    assert.strictEqual(brand.api.mutations().length, writes);
    assert.strictEqual(brand.envFile(), kept);
    assert.deepStrictEqual(lines.slice(lines.findIndex((line) => line.includes('edge-key')) + 1), [], 'the step names itself alone');
  });

  for (const [which, { services, ...world }] of Object.entries({
    'a whole walk of a brand that moved to a new domain, its live backend with the key': { live: backendWith('the-key') },
    'a whole walk of a brand that moved to a new domain, with nothing live yet': {},
    'a walk of --service=cloud alone': { proxied: true, services: ['cloud'] },
  })) {
    test(`${which}, whose zone has no rule for the key of .env, ends with the rule, and the deploy leaves the API open`, async (t) => {
      const brand = await edgeWalk(t, { key: 'the-key', ...world });

      await brand.walk(services);

      assert.deepStrictEqual([brand.sent(), brand.key()], ['the-key', 'the-key']);
      brand.deploy();
      assert.strictEqual(await brand.visitor(), 200);
    });
  }

  test('what the edge service warned of in this walk is neither printed nor recorded a second time', async (t) => {
    const lines = captureConsole(t);
    const brand = await edgeWalk(t, { proxied: true, live: olderBackend });

    const warned = await brand.walk();

    assert.deepStrictEqual(operationsOf(warned), [EDGE_STEP]);
    assert.strictEqual(lines.filter((line) => line.includes(warned[0].reason)).length, 1, lines.join('\n'));
  });

  test('a warning for another reason than the one of the edge service is given', async (t) => {
    // No DNS record for the edge service, then one, behind which an older backend answers
    const brand = await edgeWalk(t, { key: 'the-key', live: olderBackend });

    const warned = await brand.walk();

    assert.deepStrictEqual(operationsOf(warned), [EDGE_STEP, 'edge-key']);
    assert.match(warned[0].reason, /DNS record/);
    assert.match(warned[1].reason, /older/);
  });

  test('a subdomain no certificate reaches, whose record a hand put behind Cloudflare: the walks take it off, then name the way out, and the API stays open', async (t) => {
    const brand = await edgeWalk(t, { domain: SUB, proxied: true, live: backendWith('') });

    await brand.walk();
    assert.strictEqual(await brand.visitor(), 200, 'after the walk that took the record off');

    const warned = await brand.walk();
    assert.deepStrictEqual(operationsOf(warned), [EDGE_STEP]);
    assert.match(warned[0].reason, /OMEGA_EDGE_KEY out of .*\.env.*deploy/i);
    assert.ok(!warned[0].reason.includes('--service=cloud'), warned[0].reason);

    brand.setKey('');
    brand.deploy();
    assert.strictEqual(await brand.visitor(), 200, 'after the deploy');
    assert.deepStrictEqual(await brand.walk(), []);
    assert.strictEqual(brand.key(), undefined, 'and no walk makes another');
  });

  test('a subdomain whose certificates the token may not read keeps its record behind Cloudflare, each walk names the missing permission once, and the API stays open', async (t) => {
    const lines = captureConsole(t);
    const brand = await edgeWalk(t, { domain: SUB, key: 'the-key', proxied: true, sent: 'the-key', certificate: null, live: backendWith('the-key') });

    for (const services of [['edge', 'cloud'], ['cloud']]) {
      lines.length = 0;

      await brand.walk(services);

      assert.deepStrictEqual(brand.api.mutations(), []);
      assert.strictEqual(lines.filter((line) => /missing the permission ".*Certificates/.test(line)).length, 1, lines.join('\n'));
      assert.strictEqual(await brand.visitor(), 200);
    }
  });

  test('a zone that is paused passes nothing on, so its brand gets no key, and the deploy leaves the API open', async (t) => {
    const brand = await edgeWalk(t, { proxied: true, zone: { paused: true }, live: backendWith('') });

    await brand.walk();

    assert.deepStrictEqual([brand.rules(), brand.key()], [null, undefined]);
    brand.deploy();
    assert.strictEqual(await brand.visitor(), 200);
  });

  for (const [which, world] of Object.entries({
    'a dry run': { dryRun: true },
    'a project several brands share': { cloud: { shared: true } },
    'a run with no Cloudflare token': { token: false },
    'a brand whose edge service is off': { edge: { providers: { cloudflare: { enabled: false } } } },
  })) {
    test(`${which} makes no rule and no key`, async (t) => {
      const brand = await edgeWalk(t, { proxied: true, ...world });

      await brand.walk(['cloud']);

      assert.deepStrictEqual([brand.rules(), brand.key()], [null, undefined]);
    });
  }
});
