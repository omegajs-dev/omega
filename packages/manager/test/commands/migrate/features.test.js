/**
 * Brand-root `omega migrate` on the old plan copy: each product's `limits` and
 * its old `features` list become the top-level `features` catalog and the
 * product's `features` map in one write, and a copy that cannot become one
 * catalog is refused with the products left as written. Real files, the real
 * command.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');
const { loadConfig } = require('@omega.js/config');

const { stageBrand, runMigrate, block } = require('../../lib/migrate-harness.js');

const readConfig = (brand) => fs.readFileSync(path.join(brand, 'config', 'omega.json5'), 'utf8');

// A brand whose payment block is <payment>, written as it would sit in the file
const brandWith = (payment, extra = '') => `// Fixture Brand
{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
${extra}
  payment: ${payment},

  targets: { web: { type: 'web' } }, // keep me
}
`;

// The four-plan shape: four limits on every plan, three rows on every plan, three more on some
const FOUR_PLANS = brandWith(`{
    // The plans, cheapest first
    products: [
      {
        id: 'starter',
        type: 'subscription',
        // Monthly allowances
        limits: { credits: 100, agents: 1, maxStoredMessages: 20, maxHistoryMessages: 5 },
        features: [
          { id: 'agents', name: 'AI agents', icon: 'robot', definition: 'Chatbots trained on your content' },
          { id: 'credits', name: 'Message credits', icon: 'fa-solid fa-coins' },
          { id: 'training_data', name: 'Training data', icon: 'database', value: '500 chars' },
        ],
      },
      {
        id: 'growth',
        type: 'subscription',
        limits: { credits: 1000, agents: 3, maxStoredMessages: 100, maxHistoryMessages: 10 },
        features: [
          { id: 'agents', name: 'AI agents', icon: 'robot' },
          { id: 'credits', name: 'Message credits' },
          { id: 'training_data', name: 'Training data', value: '5,000 chars' },
          { id: 'analytics', name: 'Analytics', icon: 'chart-line' },
        ],
      },
      {
        id: 'pro',
        type: 'subscription',
        limits: { credits: 5000, agents: 10, maxStoredMessages: 500, maxHistoryMessages: 20 },
        features: [
          { id: 'agents', name: 'AI agents', icon: 'robot' },
          { id: 'credits', name: 'Message credits' },
          { id: 'training_data', name: 'Training data', value: '50,000 chars' },
          { id: 'languages', name: 'Languages', value: '30+' },
        ],
      },
      {
        id: 'scale',
        type: 'subscription',
        limits: { credits: -1, agents: -1, maxStoredMessages: -1, maxHistoryMessages: 50 },
        features: [
          { id: 'agents', name: 'AI agents', icon: 'robot' },
          { id: 'credits', name: 'Message credits' },
          { id: 'training_data', name: 'Training data', value: 'Unlimited' },
          { id: 'analytics', name: 'Analytics' },
          { id: 'integrations', name: 'Integrations', icon: 'plug' },
        ],
      },
    ],
  }`);

// One plan whose product carries <product>, beside an optional catalog <extra>
const onePlan = (product, extra) => brandWith(`{\n    products: [\n      ${product},\n    ],\n  }`, extra);

const configBlock = (text) => block(text, 'config/omega.json5');
const refusals = (text) => configBlock(text).split('\n').filter((line) => line.includes('refused'));
const AGAIN = 'then run `omega migrate --execute` again';

describe('migrate-features', () => {
  test('migrate --execute: a lone limit becomes a counted catalog entry named from its id and the product\'s map, and the brand loads', async (t) => {
    const brand = stageBrand(onePlan("{ id: 'basic', type: 'subscription', limits: { credits: 5 } }"));

    const { text, code } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(readConfig(brand));
    assert.deepStrictEqual(parsed.features, { credits: { name: 'Credits', usage: {} } }, text);
    assert.deepStrictEqual(parsed.payment.products[0], { id: 'basic', type: 'subscription', features: { credits: 5 } }, text);
    assert.deepStrictEqual(loadConfig(brand).errors, []);
    assert.strictEqual(code, undefined, text);
  });

  test('migrate --execute: four plans\' limits and lists become one catalog in first-appearance order and one map per plan', async (t) => {
    const brand = stageBrand(FOUR_PLANS);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(readConfig(brand));
    assert.deepStrictEqual(Object.keys(parsed.features), ['agents', 'credits', 'training_data', 'maxStoredMessages', 'maxHistoryMessages', 'analytics', 'languages', 'integrations'], text);
    assert.deepStrictEqual(parsed.features.agents, { name: 'AI agents', icon: 'fa-solid fa-robot', definition: 'Chatbots trained on your content', usage: {} });
    assert.deepStrictEqual(parsed.features.credits, { name: 'Message credits', icon: 'fa-solid fa-coins', usage: {} });
    assert.deepStrictEqual(parsed.features.training_data, { name: 'Training data', icon: 'fa-solid fa-database' });
    assert.deepStrictEqual(parsed.features.maxStoredMessages, { name: 'Max stored messages', usage: {} });
    assert.deepStrictEqual(parsed.features.analytics, { name: 'Analytics', icon: 'fa-solid fa-chart-line' });
    assert.deepStrictEqual(parsed.payment.products[0].features, { agents: 1, credits: 100, training_data: '500 chars', maxStoredMessages: 20, maxHistoryMessages: 5 });
    assert.deepStrictEqual(parsed.payment.products[3].features, { agents: -1, credits: -1, training_data: 'Unlimited', analytics: true, integrations: true, maxStoredMessages: -1, maxHistoryMessages: 50 });
    assert.ok(parsed.payment.products.every((product) => !('limits' in product)), 'every limits is gone');
    assert.deepStrictEqual(loadConfig(brand).errors, []);
    assert.strictEqual(code, undefined, text);
  });

  test('migrate --execute: a list with no limits becomes a map of each value, or true, and its ids enter the catalog as perks', async (t) => {
    const brand = stageBrand(onePlan("{ id: 'free', type: 'subscription', features: [{ id: 'support', name: 'Email support', value: 'Email' }, { id: 'api', name: 'API access' }] }"));

    const { text } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(readConfig(brand));
    assert.deepStrictEqual(parsed.payment.products[0].features, { support: 'Email', api: true }, text);
    assert.deepStrictEqual(parsed.features, { support: { name: 'Email support' }, api: { name: 'API access' } }, text);
  });

  test('migrate --execute: two plans naming one feature differently refuse the move once, naming both, the products as written', async (t) => {
    const source = brandWith(`{
    products: [
      { id: 'basic', type: 'subscription', limits: { credits: 5 }, features: [{ id: 'support', name: 'Email support' }] },
      { id: 'pro', type: 'subscription', limits: { credits: 50 }, features: [{ id: 'support', name: 'Priority support' }] },
    ],
  }`);
    const brand = stageBrand(source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(refusals(text), ['  error   refused payment.products[1].features: two products name the feature support differently ("Email support", "Priority support"); make them one name by hand, then run `omega migrate --execute` again'], text);
    assert.strictEqual(readConfig(brand), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: a list row giving a value to a feature its own product limits is refused, naming the product and the id', async (t) => {
    const source = onePlan("{ id: 'basic', type: 'subscription', limits: { messages: 100 }, features: [{ id: 'messages', name: 'Messages', value: '100 messages' }] }");
    const brand = stageBrand(source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(refusals(text), [`  error   refused payment.products[0].features: the feature messages has both a limit (100) and a value ("100 messages") on this product, and a product names one value per feature now; keep one by hand, ${AGAIN}`], text);
    assert.strictEqual(readConfig(brand), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: a limits that is not an object is refused, naming the product, the products as written', async (t) => {
    for (const limits of ['5', '[]']) {
      const source = onePlan(`{ id: 'basic', type: 'subscription', limits: ${limits}, features: [{ id: 'support', name: 'Email support' }] }`);
      const brand = stageBrand(source);

      const { text, code } = await runMigrate(t, brand, { execute: true });

      assert.deepStrictEqual(refusals(text), [`  error   refused payment.products[0].limits: limits is ${limits}, not an object of feature ids, so it can become no features map; write the product's features map by hand, ${AGAIN}`], text);
      assert.strictEqual(readConfig(brand), source);
      assert.strictEqual(code, 1);
    }
  });

  test('migrate --execute: an id one product limits and another lists with no value is refused, naming that product and the id', async (t) => {
    const source = brandWith(`{
    products: [
      { id: 'basic', type: 'subscription', limits: { credits: 5 } },
      { id: 'pro', type: 'subscription', features: [{ id: 'credits', name: 'Credits' }] },
    ],
  }`);
    const brand = stageBrand(source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(refusals(text), [`  error   refused payment.products[1].features: the feature credits is counted (a product limits it), but this product lists it with neither a limit nor a value; write its number by hand, ${AGAIN}`], text);
    assert.strictEqual(readConfig(brand), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: a product\'s authored map giving a limited id a different value is refused, naming the id and both values', async (t) => {
    const source = onePlan("{ id: 'basic', type: 'subscription', features: { credits: 10 }, limits: { credits: 5 } }");
    const brand = stageBrand(source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(refusals(text), [`  error   refused payment.products[0].limits: the product's features map already gives credits 10, and its limit says 5; keep one by hand, ${AGAIN}`], text);
    assert.strictEqual(readConfig(brand), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: a features row with no id is refused, naming the product', async (t) => {
    const source = onePlan("{ id: 'basic', type: 'subscription', features: [{ name: 'Email support' }] }");
    const brand = stageBrand(source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(refusals(text), [`  error   refused payment.products[0].features: a features row names no id, so it can become no catalog entry; give it one by hand, ${AGAIN}`], text);
    assert.strictEqual(readConfig(brand), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: a product\'s authored map keeps every entry, and its limit joins it', async (t) => {
    const brand = stageBrand(onePlan("{ id: 'basic', type: 'subscription', features: { support: true }, limits: { credits: 10 } }"));

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(JSON5.parse(readConfig(brand)).payment.products[0].features, { support: true, credits: 10 }, text);
  });

  test('migrate --execute: a counted entry the catalog already authors stays byte for byte, and the product\'s value is written', async (t) => {
    const authored = "    credits: { name: 'Credits', icon: 'fa-solid fa-coins', usage: { pace: false } }, // authored";
    const brand = stageBrand(onePlan("{ id: 'basic', type: 'subscription', limits: { credits: 5 } }", `\n  features: {\n${authored}\n  },\n`));

    const { text } = await runMigrate(t, brand, { execute: true });

    const written = readConfig(brand);
    assert.ok(written.includes(`${authored}\n`), written);
    assert.deepStrictEqual(JSON5.parse(written).payment.products[0].features, { credits: 5 }, text);
  });

  test('migrate --execute: a limit on a feature the catalog authors as a perk is refused, naming the feature', async (t) => {
    const source = onePlan("{ id: 'basic', type: 'subscription', limits: { credits: 5 } }", "\n  features: { credits: { name: 'Credits' } },\n");
    const brand = stageBrand(source);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.match(configBlock(text), /error\s+refused payment\.products\[0\]\.limits: .*credits/, text);
    assert.strictEqual(readConfig(brand), source);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: products inside a web entry write their catalog in that entry, nothing at the root', async (t) => {
    const brand = stageBrand("{\n  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },\n  targets: { web: { type: 'web', payment: { products: [{ id: 'basic', type: 'subscription', limits: { credits: 5 } }] } } },\n}\n");

    const { text } = await runMigrate(t, brand, { execute: true });

    const parsed = JSON5.parse(readConfig(brand));
    assert.deepStrictEqual(parsed.targets.web.features, { credits: { name: 'Credits', usage: {} } }, text);
    assert.deepStrictEqual(parsed.targets.web.payment.products[0].features, { credits: 5 }, text);
    assert.strictEqual(parsed.features, undefined, text);
  });

  test('migrate: a bare run prints every product move and catalog entry as due, writes nothing and exits 1', async (t) => {
    const brand = stageBrand(FOUR_PLANS);

    const { text, code } = await runMigrate(t, brand);

    const lines = configBlock(text);
    assert.ok(lines.includes('due     move payment.products[0].limits and payment.products[0].features → payment.products[0].features = {"agents":1,"credits":100,"training_data":"500 chars","maxStoredMessages":20,"maxHistoryMessages":5}'), text);
    assert.ok(lines.includes('due     add features.maxStoredMessages = {"name":"Max stored messages","usage":{}}'), text);
    assert.strictEqual(lines.split('\n').filter((line) => line.includes('due     move payment.products[')).length, 4, text);
    assert.strictEqual(lines.split('\n').filter((line) => line.includes('due     add features.')).length, 8, text);
    assert.strictEqual(readConfig(brand), FOUR_PLANS);
    assert.strictEqual(code, 1);
  });

  test('migrate --execute: a converted brand reruns byte-identical, its block reporting nothing', async (t) => {
    const brand = stageBrand(FOUR_PLANS);
    await runMigrate(t, brand, { execute: true });
    const written = readConfig(brand);

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.strictEqual(readConfig(brand), written);
    assert.match(configBlock(text), /no retired keys/, text);
  });

  test('migrate: a limit its product\'s map already gives is named for removal in a bare run, and --execute reports the removal', async (t) => {
    const source = onePlan("{ id: 'a', type: 'subscription', limits: { saves: 100 }, features: { saves: 100 } }", "\n  features: { saves: { name: 'Saves', usage: {} } },\n");
    const brand = stageBrand(source);
    const why = 'a product names one VALUE per feature';

    const bare = await runMigrate(t, brand);
    assert.ok(configBlock(bare.text).includes(`due     remove payment.products[0].limits → payment.products[].features: ${why}`), bare.text);
    assert.strictEqual(readConfig(brand), source);

    const { text } = await runMigrate(t, brand, { execute: true });
    assert.ok(configBlock(text).includes(`removed payment.products[0].limits → payment.products[].features: ${why}`), text);
    assert.deepStrictEqual(JSON5.parse(readConfig(brand)).payment.products[0], { id: 'a', type: 'subscription', features: { saves: 100 } }, text);
  });

  test('migrate: a limit its product\'s map already gives is named for removal beside another product\'s move', async (t) => {
    const brand = stageBrand(brandWith(`{
    products: [
      { id: 'a', type: 'subscription', limits: { saves: 100 }, features: { saves: 100 } },
      { id: 'b', type: 'subscription', limits: { saves: 500 } },
    ],
  }`, "\n  features: { saves: { name: 'Saves', usage: {} } },\n"));

    const { text } = await runMigrate(t, brand);

    const lines = configBlock(text);
    assert.ok(lines.includes('due     remove payment.products[0].limits → payment.products[].features: '), text);
    assert.ok(lines.includes('due     move payment.products[1].limits → payment.products[1].features = {"saves":500}'), text);
  });

  test('migrate --execute: one product listing a feature id twice is refused, naming the product and the id, the products as written', async (t) => {
    for (const rows of ["{ id: 's', name: 'S', value: 5 }, { id: 's', name: 'S', value: 7 }", "{ id: 's', name: 'S' }, { id: 's', name: 'T' }"]) {
      const source = onePlan(`{ id: 'basic', type: 'subscription', features: [${rows}] }`);
      const brand = stageBrand(source);

      const { text, code } = await runMigrate(t, brand, { execute: true });

      assert.deepStrictEqual(refusals(text), [`  error   refused payment.products[0].features: this product lists the feature s twice; keep one row by hand, ${AGAIN}`], text);
      assert.strictEqual(readConfig(brand), source);
      assert.strictEqual(code, 1);
    }
  });

  test('migrate --execute: the file\'s other comments survive the move', async (t) => {
    const brand = stageBrand(FOUR_PLANS);

    await runMigrate(t, brand, { execute: true });

    const written = readConfig(brand);
    for (const comment of ['// Fixture Brand', '// The plans, cheapest first', '}, // keep me']) assert.ok(written.includes(comment), `${comment}: ${written}`);
  });

  test('migrate --execute: a limit whose id is named like a built-in lands in the product\'s map', async (t) => {
    const brand = stageBrand(onePlan("{ id: 'basic', type: 'subscription', limits: { constructor: 5 } }"));

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(JSON5.parse(readConfig(brand)).payment.products[0].features, { constructor: 5 }, text);
  });

  test('migrate --execute: a catalog feature named like a built-in is kept, never named for removal', async (t) => {
    const brand = stageBrand(brandWith("{ products: [{ id: 'basic', type: 'subscription', features: { constructor: true } }] }", "\n  features: { constructor: { name: 'Builder' } },\n"));

    const { text } = await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(JSON5.parse(readConfig(brand)).features, { constructor: { name: 'Builder' } }, text);
    assert.doesNotMatch(text, /remove features\.constructor/, text);
  });

  test('migrate --execute: a row\'s short-prefix icon class is kept as written, and a bare name is wrapped', async (t) => {
    const brand = stageBrand(onePlan("{ id: 'basic', type: 'subscription', features: [{ id: 'star', name: 'Star', icon: 'fas fa-star' }, { id: 'bell', name: 'Bell', icon: 'far fa-bell' }, { id: 'bot', name: 'Bot', icon: 'robot' }] }"));

    const { text } = await runMigrate(t, brand, { execute: true });

    const { features } = JSON5.parse(readConfig(brand));
    assert.deepStrictEqual([features.star.icon, features.bell.icon, features.bot.icon], ['fas fa-star', 'far fa-bell', 'fa-solid fa-robot'], text);
  });
});
