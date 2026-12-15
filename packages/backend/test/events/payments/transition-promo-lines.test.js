/**
 * Test: the promo line + totals that `new-subscription` and `purchase-completed`
 * pre-compute in `_computed` for the order email. Three shapes reach them: a
 * percent code, a flat-amount code, and a valid discount carrying NEITHER (an
 * order written before the amount field existed). The third must render no promo
 * line and must not throw: the handlers run fire-and-forget, so a TypeError here
 * silently costs the customer their confirmation email. The totals go through
 * applyToAmount() for every shape, so `totalToday` is what was actually charged.
 * The REAL transition modules run on a real instance, and each email through the real
 * mailer, up to the capture a testing run has for SendGrid.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const newSubscription = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/subscription/new-subscription.js'));
const purchaseCompleted = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/one-time/purchase-completed.js'));
const discountCodes = require('../../../dist/omega/libraries/payment/discount-codes.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownMailer } = require('../../lib/_own-omega.js');

const PRICE = 49.99;
const UID = '_test-transition-promo';

// What an order written before the amount field existed looks like coming back
// out of Firestore: valid, named, and carrying no shape either reader can use
const LEGACY_SHAPELESS_DISCOUNT = { valid: true, code: 'LEGACYCODE', duration: 'once' };

const USER_DOC = { auth: { uid: UID, email: `${UID}@example.com` } };

/** Run a transition over `context`; answers the `_computed` its email carried and every error line. */
async function runTransition(transition, context) {
  const { ctx, calls, sent, statuses } = ownMailer();

  await transition({ before: {}, uid: UID, userDoc: USER_DOC, ctx, ...context });
  await statuses();

  return {
    computed: sent[0]?.data?.content?._computed,
    errors: calls.filter(({ level }) => level === 'error').map(({ line }) => line),
  };
}

function runSubscription(discount, { isTrial = false } = {}) {
  return runTransition(newSubscription, {
    after: {
      product: { id: 'premium', name: 'Premium' },
      payment: { frequency: 'monthly' },
      trial: { claimed: isTrial },
    },
    order: {
      id: 'ORD-PROMO-SUB',
      type: 'subscription',
      discount: discount,
      unified: { product: { id: 'premium', name: 'Premium' }, payment: { price: PRICE, frequency: 'monthly' } },
    },
  });
}

function runOneTime(discount) {
  return runTransition(purchaseCompleted, {
    after: { product: { id: 'credits-100', name: '100 Credits' }, payment: { price: PRICE, resourceId: 'ch_test_promo' } },
    order: {
      id: 'ORD-PROMO-ONE',
      type: 'one-time',
      discount: discount,
      unified: { product: { id: 'credits-100', name: '100 Credits' }, payment: { price: PRICE } },
    },
  });
}

describe('Order-confirmation transitions: promo line + totals per discount shape', () => {
  test('a-percent-code-renders-a-percent-line', async () => {
    const { computed } = await runSubscription(discountCodes.validate('WELCOME15'));

    assert.ok(computed, 'The transition should have composed the email');
    assert.strictEqual(computed.promoCode, 'WELCOME15', 'The line names the code');
    assert.strictEqual(computed.promoPercent, 15, 'A percent code quotes its percent');
    assert.strictEqual(computed.promoSavings, '7.50', 'It saved 15% of the price');
    assert.strictEqual(computed.totalToday, '42.49', 'The total is what was actually charged');
    assert.strictEqual(computed.firstChargeAmount, '42.49', 'The first charge matches');
    assert.strictEqual('promoAmount' in computed, false, 'A percent code quotes no dollar amount');
  });

  test('an-amount-code-renders-a-money-line-and-the-discounted-total', async () => {
    const { computed } = await runSubscription(discountCodes.validate('WELCOME10OFF'));

    assert.strictEqual(computed.promoCode, 'WELCOME10OFF', 'The line names the code');
    assert.strictEqual(computed.promoAmount, '10.00', 'A flat-dollar code quotes its dollars');
    assert.strictEqual(computed.promoSavings, '10.00', 'It saved the full $10');
    assert.strictEqual(computed.totalToday, '39.99', 'The receipt must not quote the list price');
    assert.strictEqual('promoPercent' in computed, false, 'An amount code quotes no percentage');
  });

  test('a-discount-with-neither-shape-renders-no-promo-line-and-does-not-throw', async () => {
    // An order written before the amount field existed. The handler is
    // dispatched fire-and-forget, so a throw here costs the email silently.
    const { computed, errors } = await runSubscription(LEGACY_SHAPELESS_DISCOUNT);

    assert.ok(computed, 'The email should still be composed');
    assert.strictEqual('promoCode' in computed, false, 'A shapeless discount renders no promo line');
    assert.strictEqual('promoPercent' in computed, false, 'Nothing to quote as a percentage');
    assert.strictEqual('promoAmount' in computed, false, 'Nothing to quote as an amount');
    assert.strictEqual(computed.totalToday, '49.99', 'With no usable discount the full price stands');
    assert.deepStrictEqual(errors, [], 'The transition, its email rendered whole, should log no error');
  });

  test('a-trial-still-charges-nothing-today', async () => {
    const { computed } = await runSubscription(discountCodes.validate('WELCOME10OFF'), { isTrial: true });

    assert.strictEqual(computed.totalToday, '0.00', 'A trial charges nothing today');
    assert.strictEqual(computed.firstChargeAmount, '39.99', 'The first real charge is still the discounted one');
  });

  test('the-one-time-transition-behaves-the-same-for-every-shape', async () => {
    const percent = await runOneTime(discountCodes.validate('FLASH20'));
    assert.strictEqual(percent.computed.promoPercent, 20, 'A percent code quotes its percent');
    assert.strictEqual(percent.computed.totalToday, '39.99', '20% off 49.99 is 39.99');

    const amount = await runOneTime(discountCodes.validate('WELCOME10OFF'));
    assert.strictEqual(amount.computed.promoAmount, '10.00', 'A flat-dollar code quotes its dollars');
    assert.strictEqual(amount.computed.totalToday, '39.99', '$10 off 49.99 is 39.99');

    const shapeless = await runOneTime(LEGACY_SHAPELESS_DISCOUNT);
    assert.strictEqual('promoCode' in shapeless.computed, false, 'A shapeless discount renders no promo line');
    assert.strictEqual(shapeless.computed.totalToday, '49.99', 'The full price stands');
    assert.deepStrictEqual(shapeless.errors, [], 'The transition, its email rendered whole, should log no error');
  });

  test('no-discount-at-all-is-unchanged', async () => {
    const { computed } = await runSubscription(null);

    assert.strictEqual('promoCode' in computed, false, 'No code, no promo line');
    assert.strictEqual(computed.totalToday, '49.99', 'The customer pays the list price');
  });
});
