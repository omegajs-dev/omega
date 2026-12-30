/**
 * Test: a PayPal plan that is suspended after a failed payment ends as cancelled as soon as
 * somebody cancels it, and one that was suspended with no failed payment runs to its last day.
 * Neither is a payment that went through, so nobody reads that theirs did.
 *
 * The real trigger runs over a project of the case's own on the emulator (_webhook-harness.js).
 * PayPal is a cloud, so the case answers for it.
 */
const { CONFIG, runTrigger, paidSubscription, subscriberDocs, withPayPalRequest, requestReturning } = require('../../../lib/_webhook-harness.js');
const paypalWebhook = require('../../../../dist/omega/routes/payments/webhook/providers/paypal.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-paypal-failed-uid';
const ORDER_ID = '3737-3737-3737';
const RESOURCE_ID = 'I-TESTFAILED';
const EVENT_ID = 'WH-TEST-FAILED';

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days) => new Date(Date.now() - (days * DAY)).toISOString();

// The harness's brand, whose Premium is sold at PayPal too
const products = CONFIG.payment.products.map((product) => (product.id === 'premium' ? { ...product, paypal: { productId: 'PROD-premium' } } : product));

describe('A PayPal plan that is suspended, once it is cancelled', () => {
  /** The event of its cancel, run to its end, and the record after it. The month of the last payment still runs, and `failures` is what PayPal says of the failed ones. */
  async function cancelled(failures) {
    const subscription = { ...paidSubscription({ resourceId: RESOURCE_ID, orderId: ORDER_ID, provider: 'paypal' }), status: 'suspended' };
    const atPayPal = {
      id: RESOURCE_ID,
      plan_id: 'P-TEST',
      status: 'CANCELLED',
      status_update_time: daysAgo(0),
      start_time: daysAgo(60),
      custom_id: `uid:${UID},orderId:${ORDER_ID}`,
      billing_info: { last_payment: { amount: { currency_code: 'USD', value: '4.99' }, time: daysAgo(5) }, ...failures },
    };
    const plan = {
      id: 'P-TEST',
      product_id: 'PROD-premium',
      billing_cycles: [{ tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '4.99', currency_code: 'USD' } } }],
    };
    const envelope = { id: EVENT_ID, event_type: 'BILLING.SUBSCRIPTION.CANCELLED', resource: { id: RESOURCE_ID, custom_id: atPayPal.custom_id } };
    const { uid, resourceId, eventType, resourceType, category } = paypalWebhook.parseWebhook({ body: envelope });
    const request = requestReturning({ [`/v1/billing/subscriptions/${RESOURCE_ID}`]: atPayPal, '/v1/billing/plans/P-TEST': plan }, []);

    const { store } = await withPayPalRequest(request, () => runTrigger({
      uid,
      orderId: ORDER_ID,
      resourceId,
      eventId: EVENT_ID,
      eventType,
      resourceType,
      category,
      provider: 'paypal',
      raw: envelope,
      seed: subscriberDocs({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID, provider: 'paypal', subscription }),
      config: { payment: { ...CONFIG.payment, products } },
    }));

    const event = store.get(`payments-webhooks/${EVENT_ID}`);
    assert.strictEqual(event.status, 'completed', event.error);

    return { event, subscription: store.get(`users/${UID}`).subscription };
  }

  // The transition picks the mail that goes out
  test('after a failed payment it is over at once, and the mail says that it is cancelled', async () => {
    const { event, subscription: { status, cancellation } } = await cancelled({ failed_payments_count: 1, last_failed_payment: { time: daysAgo(2) } });

    assert.deepStrictEqual([status, cancellation.pending], ['cancelled', false]);
    assert.strictEqual(event.transition, 'subscription-cancelled');
  });

  test('with no failed payment it runs to its last day, and no mail says that a payment went through', async () => {
    const { event, subscription: { status, cancellation } } = await cancelled({ failed_payments_count: 0 });

    assert.deepStrictEqual([status, cancellation.pending], ['active', true]);
    assert.notStrictEqual(event.transition, 'payment-recovered');
  });
});
