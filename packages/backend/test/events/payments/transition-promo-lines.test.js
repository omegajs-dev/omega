/**
 * Test: the promo line and the totals a receipt shows, for a subscription and for a
 * thing bought once. Three shapes of a discount reach them: a percent code, a flat
 * one, and a valid discount carrying NEITHER, which an old order may hold. The third
 * must render no promo line and must not throw: a handler's throw is only logged, so
 * a TypeError here costs the customer their confirmation email. The total is what was
 * actually charged, for every shape.
 *
 * The REAL transition modules run on a real instance, and each email through the real
 * mailer, up to the capture a testing run has for SendGrid. Each is read as the
 * customer reads it.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const newSubscription = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/subscription/new-subscription.js'));
const purchaseCompleted = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/one-time/purchase-completed.js'));
const discountCodes = require('../../../dist/omega/libraries/payment/discount-codes.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownMailer } = require('../../lib/_own-omega.js');
const { textOf } = require('../../lib/_mail-links.js');

const PAID = { unitAmount: 4999, currency: 'USD' };
const UID = '_test-transition-promo';

// What an old order may hold: valid, named, and carrying no shape either reader can use
const SHAPELESS_DISCOUNT = { valid: true, code: 'LEGACYCODE', duration: 'once' };

const USER_DOC = { auth: { uid: UID, email: `${UID}@example.com` } };

/** Run a transition over the `order` of a purchase, `after`; answers the words of its mail and every error line. */
async function runTransition(transition, { order, after }) {
  const { ctx, calls, mails } = ownMailer();

  await transition({ before: {}, uid: UID, userDoc: USER_DOC, ctx, after, order: { ...order, unified: after } });

  const [{ content: [{ value: html }] }] = await mails();

  return {
    text: textOf(html),
    errors: calls.filter(({ level }) => level === 'error').map(({ line }) => line),
  };
}

function runSubscription(discount, { isTrial = false, paid = PAID } = {}) {
  return runTransition(newSubscription, {
    after: {
      product: { id: 'premium', name: 'Premium' },
      payment: { ...paid, frequency: 'monthly' },
      trial: { claimed: isTrial },
    },
    order: { id: 'ORD-PROMO-SUB', type: 'subscription', discount },
  });
}

function runOneTime(discount, { paid = PAID } = {}) {
  return runTransition(purchaseCompleted, {
    after: { product: { id: 'credits-100', name: '100 Credits' }, payment: { ...paid, resourceId: 'ch_test_promo' } },
    order: { id: 'ORD-PROMO-ONE', type: 'one-time', discount },
  });
}

/** The mail holds each of these words. */
function assertSays(text, ...words) {
  assert.deepStrictEqual(words.filter((some) => !text.includes(some)), [], `missing in: ${text}`);
}

describe('Order-confirmation transitions: promo line + totals per discount shape', () => {
  test('a-percent-code-renders-a-percent-line', async () => {
    const { text } = await runSubscription(discountCodes.validate('WELCOME15'));

    assertSays(text, 'WELCOME15 – 15% off', '−$7.50', 'Total paid today $42.49');
  });

  test('an-amount-code-renders-a-money-line-and-the-discounted-total', async () => {
    const { text } = await runSubscription(discountCodes.validate('WELCOME10OFF'));

    assertSays(text, 'WELCOME10OFF – $10.00 off', '−$10.00', 'Total paid today $39.99');
    assert.doesNotMatch(text, /% off|undefined/, 'a flat code quotes no percentage');
  });

  test('a-discount-with-neither-shape-renders-no-promo-line-and-does-not-throw', async () => {
    const { text, errors } = await runSubscription(SHAPELESS_DISCOUNT);

    assertSays(text, 'Total paid today $49.99');
    assert.ok(!text.includes('LEGACYCODE'), `a shapeless discount renders no promo line, in: ${text}`);
    assert.deepStrictEqual(errors, [], 'The transition, its email rendered whole, should log no error');
  });

  test('a-trial-still-charges-nothing-today', async () => {
    const { text } = await runSubscription(discountCodes.validate('WELCOME10OFF'), { isTrial: true });

    assertSays(text, 'Total paid today $0.00', 'you will be charged $39.99');
  });

  test('half-a-cent-goes-up-as-on-the-page-and-at-the-payment-service', async () => {
    const halfOff = { valid: true, code: 'HALFOFF', percent: 50, duration: 'once' };

    for (const run of [runSubscription, runOneTime]) {
      const { text } = await run(halfOff, { paid: { unitAmount: 1999, currency: 'USD' } });

      assertSays(text, 'HALFOFF – 50% off', 'Total paid today $10.00');
    }
  });

  test('the-one-time-transition-behaves-the-same-for-every-shape', async () => {
    const percent = await runOneTime(discountCodes.validate('FLASH20'));
    assertSays(percent.text, 'FLASH20 – 20% off', 'Total paid today $39.99');

    const amount = await runOneTime(discountCodes.validate('WELCOME10OFF'));
    assertSays(amount.text, 'WELCOME10OFF – $10.00 off', 'Total paid today $39.99');

    const shapeless = await runOneTime(SHAPELESS_DISCOUNT);
    assert.ok(!shapeless.text.includes('LEGACYCODE'), `a shapeless discount renders no promo line, in: ${shapeless.text}`);
    assertSays(shapeless.text, 'Total paid today $49.99');
    assert.deepStrictEqual(shapeless.errors, [], 'The transition, its email rendered whole, should log no error');
  });

  test('a-thing-bought-in-euros-has-its-saving-and-its-total-in-euros', async () => {
    const { text } = await runOneTime(discountCodes.validate('WELCOME10OFF'), { paid: { unitAmount: 4999, currency: 'EUR' } });

    assertSays(text, 'WELCOME10OFF – €10.00 off', '−€10.00', 'Total paid today €39.99');
    assert.ok(!text.includes('$'), `and no dollar, in: ${text}`);
  });

  test('no-discount-at-all-is-unchanged', async () => {
    const { text } = await runSubscription(null);

    assertSays(text, 'Total paid today $49.99');
    assert.ok(!text.includes(' off'), `no code, no promo line, in: ${text}`);
  });
});
