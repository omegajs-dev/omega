/**
 * /payment/checkout: a one-time buy runs on `once`, never on a cadence.
 *
 * A one-time product has no cadence price, so resolving `state.frequency` out of the
 * price list falls back to `annually`. That word rides the intent payload to the
 * confirmation URL, where the page polls for a plan a one-time purchase never writes
 * and sits on "still processing" although the payment went through.
 *
 * Everything below drives the REAL page through test/lib/checkout-boot.js, so the
 * assertion is the payload the intent route receives from a real pay click.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { bootCheckout, SUBSCRIPTION } = require('../../lib/checkout-boot.js');

// The playground's real one-time product.
const ONE_TIME = { id: 'launch-kit', name: 'Starter Library', type: 'one-time', unitAmount: { once: 4999 } };

describe('checkout-one-time-frequency', () => {
  test('a one-time checkout asks the intent route for `once`', async (t) => {
    const { look, pay } = await bootCheckout(t, {
      search: '?product=launch-kit',
      product: ONE_TIME,
    });

    assert.strictEqual((await pay()).frequency, 'once', 'the intent carries what a one-time buy actually bills on: the wrong word here is what stranded the confirmation page');
    assert.strictEqual((await look()).cadence, null, 'and the form the page armed agrees with it: no cadence is picked');
  });

  test('a cadence in the URL cannot make a one-time product recurring', async (t) => {
    // The abandoned-cart reminder rebuilds the checkout URL from the cart doc, so
    // a stored cart can link back with `frequency=annually` on a one-time product.
    // The product decides, never the param.
    const { look, pay } = await bootCheckout(t, {
      search: '?product=launch-kit&frequency=annually',
      product: ONE_TIME,
    });

    assert.strictEqual((await pay()).frequency, 'once', 'a stale cadence param is ignored on a one-time product');
    assert.strictEqual((await look()).cadence, null, 'and the radio the param picked is cleared');
  });

  test('a subscription still runs on the cadence it was sent', async (t) => {
    const { look, pay, answerEligibility } = await bootCheckout(t, {
      search: '?product=premium&frequency=monthly',
    });

    await answerEligibility(false);

    assert.strictEqual((await pay()).frequency, 'monthly', 'the URL param still picks a plan\'s term');
    assert.strictEqual((await look()).cadence, 'monthly', 'and seeds the cadence radios');
  });

  test('a subscription with no usable cadence param still falls back to the longest term', async (t) => {
    // `weekly` is a real frequency the harness product does not sell, and `once`
    // is not a cadence at all: both fall through to the longest term on offer.
    for (const param of ['weekly', 'once', '']) {
      const search = param ? `?product=premium&frequency=${param}` : '?product=premium';
      const { pay, answerEligibility } = await bootCheckout(t, { search });

      await answerEligibility(false);

      assert.strictEqual((await pay()).frequency, 'annually', `a subscription sent "${param || 'nothing'}" bills on the longest term it sells`);
    }

    assert.deepStrictEqual(Object.keys(SUBSCRIPTION.unitAmount), ['monthly', 'annually'], 'the fallback above means annually only while the harness product sells it');
  });

  test('the funnel reports what a one-time buy actually costs', async (t) => {
    // A funnel that never reads `unitAmount.once` sends begin_checkout and
    // add_payment_info a value of 0: two steps priced at nothing under a purchase
    // that reports 49.99. The networks want decimals, so 4999 is told as 49.99.
    const { until, pay } = await bootCheckout(t, {
      search: '?product=launch-kit',
      product: ONE_TIME,
    });

    await pay();
    const { funnel } = await until((seen) => assert.ok(seen.funnel.begin_checkout, 'begin_checkout fired'));

    for (const name of ['begin_checkout', 'add_payment_info']) {
      const params = funnel[name];
      assert.ok(params, `${name} fired`);
      assert.strictEqual(params.value, 49.99, `${name} carries the price the card will be charged`);
      assert.strictEqual(params.items[0].price, 49.99, `${name}'s item is priced too`);
      assert.strictEqual(params.items[0].item_category, 'one-time', `${name} classifies the item by what it is`);
      assert.strictEqual(params.items[0].item_variant, 'once', `${name} names no cadence`);
    }
  });

  test('the funnel counts a checkout in the currency the brand sells in', async (t) => {
    const { until, pay } = await bootCheckout(t, { search: '?product=launch-kit', product: ONE_TIME, currency: 'EUR' });

    await pay();
    const { funnel } = await until((seen) => assert.ok(seen.funnel.begin_checkout, 'begin_checkout fired'));

    assert.deepStrictEqual([funnel.begin_checkout.currency, funnel.add_payment_info.currency], ['EUR', 'EUR']);
  });

  test('a subscription\'s funnel value still follows its cadence', async (t) => {
    const { until } = await bootCheckout(t, {
      search: '?product=premium&frequency=monthly',
    });

    const { funnel } = await until((seen) => assert.ok(seen.funnel.begin_checkout, 'begin_checkout fired'));

    assert.strictEqual(funnel.begin_checkout.value, 10, 'the monthly price, from the same catalog read');
    assert.strictEqual(funnel.begin_checkout.items[0].item_variant, 'monthly', 'and the cadence it is billed on');
  });
});
