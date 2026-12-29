/**
 * Brand-root `omega migrate` on the old spellings of an amount: a product's
 * `prices` becomes `unitAmount`, a whole number in the smallest unit of the
 * currency the same file names, `prices.amount` becomes its `once`, and the save
 * offer's `amount` its `unitAmount`. Real files, the real command.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');
const { loadConfig } = require('@omega.js/config');

const { stageBrand, runMigrate, block } = require('../../lib/migrate-harness.js');

/** A brand's config with `products` as they are written, `payment` beside them. */
const sellingSource = (products, payment = '') => `// Fixture Brand
{
  brand: {
    id: 'fixture-brand',
    name: 'Fixture Brand',
    url: 'https://fixture-brand.test',
  },

  payment: {
    ${payment}
    products: [
      // What the brand sells
      ${products}
    ],
  },

  targets: {
    web: { type: 'web' }, // keep me
  },
}
`;

const PLAN = "{ id: 'plus', name: 'Plus', type: 'subscription', prices: { monthly: 9.99, annually: 99.99 } },";

const readConfig = (brand) => fs.readFileSync(path.join(brand, 'config', 'omega.json5'), 'utf8');
const productOf = (brand) => JSON5.parse(readConfig(brand)).payment.products[0];

describe('migrate-prices', () => {
  test('migrate: a bare run prints the old key and the line to write instead, and writes nothing', async (t) => {
    const brand = stageBrand(sellingSource(PLAN));

    const { text, code } = await runMigrate(t, brand);

    const line = block(text, 'config/omega.json5').split('\n').find((entry) => entry.includes('payment.products[0].prices'));
    assert.ok(line?.includes('payment.products[0].unitAmount'), text);
    assert.ok(line.includes('999') && line.includes('9999'), line);
    assert.strictEqual(code, 1);
    assert.strictEqual(readConfig(brand), sellingSource(PLAN));
  });

  test('migrate --execute: a plan\'s prices are whole numbers under `unitAmount`, the comments stay, and the brand loads', async (t) => {
    const brand = stageBrand(sellingSource(PLAN));

    await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(productOf(brand), { id: 'plus', name: 'Plus', type: 'subscription', unitAmount: { monthly: 999, annually: 9999 } });
    for (const comment of ['// Fixture Brand', '// What the brand sells', '// keep me']) assert.ok(readConfig(brand).includes(comment), comment);
    assert.deepStrictEqual(loadConfig(brand).errors, []);
  });

  test('migrate --execute: a second run has nothing to say and changes nothing', async (t) => {
    const brand = stageBrand(sellingSource(PLAN));
    await runMigrate(t, brand, { execute: true });
    const converted = readConfig(brand);

    const { text, code } = await runMigrate(t, brand, { execute: true });

    assert.match(block(text, 'config/omega.json5'), /no retired keys/i);
    assert.strictEqual(code, undefined);
    assert.strictEqual(readConfig(brand), converted);
  });

  test('migrate --execute: a one-time product\'s `prices.amount` is its `unitAmount.once`', async (t) => {
    const brand = stageBrand(sellingSource("{ id: 'kit', name: 'Kit', type: 'one-time', prices: { amount: 9.99 } },"));

    await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(productOf(brand), { id: 'kit', name: 'Kit', type: 'one-time', unitAmount: { once: 999 } });
    assert.deepStrictEqual(loadConfig(brand).errors, []);
  });

  test('migrate --execute: a stray `amount` on a plan moves to `once` and the load then refuses it', async (t) => {
    // The row is type-blind, so a subscription's `amount` becomes `once`; the
    // validator refuses `once` on a plan, so the brand hears about it loudly
    const brand = stageBrand(sellingSource("{ id: 'plan', name: 'Plan', type: 'subscription', prices: { monthly: 9.99, amount: 9.99 } },"));

    await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(productOf(brand).unitAmount, { monthly: 999, once: 999 }, 'the row moved it like any other');
    const { errors } = loadConfig(brand);
    assert.ok(errors.some((error) => error.includes('(plan) price "once"') && error.includes('monthly')), `the load refuses it, naming the cadence keys: ${errors.join(' | ')}`);
  });

  for (const [what, prices, named] of [
    ['`amount` beside `once` says one price twice', '{ amount: 9.99, once: 19.99 }', 'once'],
    ['a price with more digits than its currency has is no amount', '{ once: 9.999 }', '9.999'],
  ]) {
    test(`migrate --execute: ${what}, so the row is refused and the file stays`, async (t) => {
      const source = sellingSource(`{ id: 'kit', name: 'Kit', type: 'one-time', prices: ${prices} },`);
      const brand = stageBrand(source);

      const { text, code } = await runMigrate(t, brand, { execute: true });

      const refused = block(text, 'config/omega.json5').split('\n').filter((line) => line.includes('refused payment.products[0].prices'));
      assert.strictEqual(refused.length, 1, text);
      assert.ok(refused[0].includes(named), refused[0]);
      assert.strictEqual(code, 1);
      assert.strictEqual(readConfig(brand), source);
    });
  }

  test('migrate --execute: the save offer\'s `amount` is a whole number too, in an overlay and in a target\'s entry', async (t) => {
    const brand = stageBrand(sellingSource('', '').replace("web: { type: 'web' }", "web: { type: 'web', payment: { winback: { amount: 7.5 } } }"));
    const overlay = path.join(brand, 'config', 'omega.production.json5');
    jetpack.write(overlay, '{\n  payment: { winback: { amount: 7.5 } },\n}\n');

    await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(JSON5.parse(readConfig(brand)).targets.web.payment, { winback: { unitAmount: 750 } });
    assert.deepStrictEqual(JSON5.parse(jetpack.read(overlay)).payment, { winback: { unitAmount: 750 } });
  });

  test('migrate --execute: a brand whose save offer was a flat `amount` loads with it, whole and for its website', async (t) => {
    const brand = stageBrand(sellingSource(PLAN, 'winback: { amount: 7.5 },'));

    await runMigrate(t, brand, { execute: true });

    for (const target of [undefined, 'web']) {
      const { config, errors } = loadConfig(brand, target);
      assert.deepStrictEqual([errors, config.payment.winback.unitAmount, config.payment.winback.percent ?? null], [[], 750, null], target);
    }
  });

  test('migrate --execute: the currency the file names says how many digits a price has', async (t) => {
    const brand = stageBrand(sellingSource("{ id: 'plus', name: 'Plus', type: 'subscription', prices: { monthly: 1000 } },", "currency: 'JPY',"));

    await runMigrate(t, brand, { execute: true });

    assert.deepStrictEqual(productOf(brand).unitAmount, { monthly: 1000 });
  });
});
