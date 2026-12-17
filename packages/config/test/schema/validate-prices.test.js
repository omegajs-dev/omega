/**
 * validate-prices.test.js: every product names its type, its prices name only
 * the keys that type sells (a subscription its cadences, a one-time product
 * `once`), and a paid product always names one, so no misspelled or missing
 * price reaches a page that would show it as free. `soldCadences` is the one
 * answer to which cadences a plan sells.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { validateConfig, SUBSCRIPTION_CADENCES, soldCadences } = require('../../src/index.js');

const VALID = { brand: { id: 'sandbox-brand', name: 'Sandbox Brand' } };

const errorsFor = (product) => validateConfig({ ...VALID, payment: { products: [product] } }).errors;

const notAKey = (id, key, type) => `config.payment.products[0] (${id}) price "${key}" is not a ${type} price key: a ${type} product prices `;

describe('validate-prices', () => {
  test('a subscription priced only by a misspelled cadence fails, naming the product and the key', () => {
    const errors = errorsFor({ id: 'premium', type: 'subscription', prices: { monthy: 4.99 } });

    assert.ok(errors.some((error) => error.startsWith(notAKey('premium', 'monthy', 'subscription'))), errors.join(' | '));
    assert.ok(errors.includes('config.payment.products[0] (premium) has no subscription price'), errors.join(' | '));
  });

  test('a one-time product with no `once` fails, naming the product', () => {
    for (const prices of [{ onse: 9 }, {}, undefined]) {
      const errors = errorsFor({ id: 'credits', type: 'one-time', ...(prices ? { prices } : {}) });

      assert.ok(errors.includes('config.payment.products[0] (credits) has no one-time price'), `${JSON.stringify(prices)}: ${errors.join(' | ')}`);
    }

    const misspelled = errorsFor({ id: 'credits', type: 'one-time', prices: { onse: 9 } });
    assert.ok(misspelled.some((error) => error.startsWith(notAKey('credits', 'onse', 'one-time'))), misspelled.join(' | '));
  });

  test('a key another type sells is refused beside a real price, by the same rule', () => {
    // `once` on a plan, `amount` anywhere and a cadence on a one-time product are
    // each a price nothing reads, whatever price stands beside them.
    for (const [product, key, type] of [
      [{ id: 'premium', type: 'subscription', prices: { monthly: 9.99, once: 9.99 } }, 'once', 'subscription'],
      [{ id: 'premium', type: 'subscription', prices: { monthly: 9.99, amount: 9.99 } }, 'amount', 'subscription'],
      [{ id: 'credits', type: 'one-time', prices: { once: 9.99, monthly: 9.99 } }, 'monthly', 'one-time'],
    ]) {
      const errors = errorsFor(product);

      assert.strictEqual(errors.length, 1, errors.join(' | '));
      assert.ok(errors[0].startsWith(notAKey(product.id, key, type)), errors[0]);
    }
  });

  test('a product with no type fails, naming it, and its prices are not judged', () => {
    // Priced as no type sells, so a price check that still ran would add its own error.
    const errors = errorsFor({ id: 'untyped', prices: { monthly: 9.99, once: 9.99 } });

    assert.deepStrictEqual(errors, ['config.payment.products[0] (untyped) has no type: a product is "subscription" or "one-time"']);
  });

  test('a misspelled type fails, naming the product and the value', () => {
    const errors = errorsFor({ id: 'premium', type: 'subscripton', prices: { monthly: 9.99 } });

    assert.deepStrictEqual(errors, ['config.payment.products[0] (premium) type "subscripton" is not a product type: a product is "subscription" or "one-time"']);
  });

  test('the cadence keys are the one list the checkout and Chargebee price by', () => {
    assert.deepStrictEqual(SUBSCRIPTION_CADENCES, ['daily', 'weekly', 'monthly', 'annually']);
  });

  test('a plan sells each cadence it prices above 0, in the cadence list\'s order', () => {
    assert.deepStrictEqual(soldCadences({ annually: 99.99, monthly: 9.99 }), ['monthly', 'annually']);
  });

  test('a cadence priced 0 is not sold, and a plan pricing only 0 sells nothing', () => {
    assert.deepStrictEqual(soldCadences({ monthly: 0, annually: 50 }), ['annually']);
    assert.deepStrictEqual(soldCadences({ monthly: 0 }), []);
  });

  test('a plan with no prices, or an empty prices object, sells nothing', () => {
    assert.deepStrictEqual(soldCadences(undefined), []);
    assert.deepStrictEqual(soldCadences({}), []);
  });

  test('a cadence key holding no number is not sold, never a throw', () => {
    assert.deepStrictEqual(soldCadences({ monthly: null, weekly: 3 }), ['weekly']);
  });

  test('a subscription with no prices is the free tier and passes', () => {
    assert.deepStrictEqual(errorsFor({ id: 'basic', type: 'subscription' }), []);
  });

  test('`once` on a one-time product and `monthly` on a plan both pass', () => {
    const { errors } = validateConfig({
      ...VALID,
      payment: {
        products: [
          { id: 'credits', type: 'one-time', prices: { once: 9.99 } },
          { id: 'premium', type: 'subscription', prices: { monthly: 9.99 } },
        ],
      },
    });

    assert.deepStrictEqual(errors, []);
  });
});
