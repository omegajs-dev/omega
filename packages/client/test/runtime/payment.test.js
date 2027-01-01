/**
 * omega.payment: the currency a brand sells in, what it sells, and one of its
 * prices as text, all read from the config the page started with. Each case asks
 * the real client in a page of its own, of a brand that sells in euros unless the
 * case says otherwise.
 */
const assert = require('node:assert/strict');
const { schemaDefaults } = require('@omega.js/config');
const { describe, test, clientPage, PAGE_CONFIG } = require('../lib/door.js');

const PRO = { id: 'pro', name: 'Pro', type: 'subscription', unitAmount: { monthly: 999 } };
const HIDDEN = { id: 'legacy', name: 'Legacy', type: 'subscription', hidden: true, unitAmount: { monthly: 500 } };
const EUROS = { currency: 'EUR', products: [PRO, HIDDEN] };

/** The `call` of a page that has started with this `payment` section. */
async function pageOf(payment) {
  return (await clientPage({ config: { ...PAGE_CONFIG, payment } })).call;
}

describe('payment', () => {
  test('a price is written in the brand\'s own currency, and in dollars for a brand that names none', async () => {
    const euros = await pageOf(EUROS);
    const unnamed = await pageOf({ products: [PRO] });

    assert.strictEqual(await euros(({ omega }) => omega.payment.formatPrice(999)), '€9.99');
    assert.strictEqual(await unnamed(({ omega }) => omega.payment.formatPrice(999)), '$9.99');
  });

  test('a page whose config has no payment section sells in the currency the config itself defaults to', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });

    assert.strictEqual(await call(({ omega }) => omega.payment.currency), schemaDefaults().payment.currency);
  });

  test('a currency that is named wins over the brand\'s, in capital or small letters', async () => {
    const call = await pageOf(EUROS);

    assert.strictEqual(await call(({ omega }) => omega.payment.formatPrice(999, { currency: 'USD' })), '$9.99');
    assert.strictEqual(await call(({ omega }) => omega.payment.formatPrice(1000, { currency: 'jpy' })), '¥1,000');
  });

  test('a currency of null, as an old record may hold, counts as none named', async () => {
    const call = await pageOf(EUROS);

    assert.strictEqual(await call(({ omega }) => omega.payment.formatPrice(999, { currency: null })), '€9.99');
  });

  test('isShort leaves the cents out of a whole amount alone', async () => {
    const call = await pageOf(EUROS);
    const texts = await call(({ omega: { payment } }) => [
      payment.formatPrice(1000),
      payment.formatPrice(1000, { isShort: true }),
      payment.formatPrice(999, { isShort: true }),
    ]);

    assert.deepStrictEqual(texts, ['€10.00', '€10', '€9.99']);
  });

  test('an amount that is no number is an empty text', async () => {
    const call = await pageOf(EUROS);
    const texts = await call(({ omega }) => [undefined, null, NaN].map((unitAmount) => omega.payment.formatPrice(unitAmount)));

    assert.deepStrictEqual(texts, ['', '', '']);
  });

  test('a part of a unit is refused, naming the amount and the currency', async () => {
    const call = await pageOf(EUROS);

    await assert.rejects(call(({ omega }) => omega.payment.formatPrice(9.5)), { message: '9.5 is no whole number of EUR' });
  });

  test('a hidden product is among the products, and is answered by its id', async () => {
    const call = await pageOf(EUROS);

    assert.deepStrictEqual(await call(({ omega }) => omega.payment.products), [PRO, HIDDEN]);
    assert.deepStrictEqual(await call(({ omega }) => omega.payment.product('legacy')), HIDDEN);
  });

  test('an id nobody sells answers null, and a brand that sells nothing has an empty list', async () => {
    const selling = await pageOf(EUROS);
    const nothing = await pageOf({ currency: 'EUR' });
    // As a brand clears the list its company has
    const cleared = await pageOf({ currency: 'EUR', products: null });

    assert.strictEqual(await selling(({ omega }) => omega.payment.product('gone')), null);
    assert.deepStrictEqual(await nothing(({ omega }) => omega.payment.products), []);
    assert.deepStrictEqual(await cleared(({ omega }) => [omega.payment.products, omega.payment.product('pro')]), [[], null]);
  });

  test('a real price of 0 is 0, never a missing one', async () => {
    const call = await pageOf(EUROS);
    const free = { id: 'starter', type: 'subscription', unitAmount: { monthly: 0 } };

    assert.strictEqual(await call(({ omega }, product) => omega.payment.unitAmount(product, 'monthly'), free), 0);
  });

  test('a price the product does not name fails, naming the product and the key', async () => {
    const call = await pageOf(EUROS);
    const monthly = { id: 'starter', type: 'subscription', unitAmount: { monthly: 500 } };

    await assert.rejects(
      call(({ omega }, product) => omega.payment.unitAmount(product, 'annually'), monthly),
      { message: 'Product "starter" has no "annually" price' },
    );
  });

  test('a page that asks before it has started is told so, never answered in dollars', async () => {
    const { call } = await clientPage();
    const asks = [
      ({ omega }) => omega.payment.formatPrice(999),
      ({ omega }) => omega.payment.currency,
      ({ omega }) => omega.payment.products,
    ];

    for (const ask of asks) {
      await assert.rejects(call(ask), { message: 'omega.payment: this page has not started, so wait for omega.ready first' });
    }
  });
});
