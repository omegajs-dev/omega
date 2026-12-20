/**
 * Test: a payment fills a user's empty name from the name the provider holds,
 * each word first letter up and the rest down, and an absent surname stays null.
 *
 * The real trigger runs over a Firestore of the case's own (_webhook-harness.js); the
 * PayPal HTTP call is the one stand-in.
 */
const { runTrigger, withPayPalRequest, requestReturning } = require('../../../lib/_webhook-harness.js');
const paypalWebhook = require('../../../../dist/omega/routes/payments/webhook/providers/paypal.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-customer-name-uid';
const ORDER_ID = '7070-7070-7070';
const PAYPAL_ORDER_ID = '_test-customer-name-paypal-order';
const EVENT_ID = '_test-customer-name-paypal-evt';
const CAPTURE_ID = '_test-customer-name-paypal-capture';
const CUSTOM_ID = `uid:${UID},orderId:${ORDER_ID},productId:premium`;

describe('The payment that fills an empty user name', () => {
  test('a PayPal order whose payer gave only `jOHN` names the user John, surname null', async () => {
    // The order as PayPal answers its capture: the payer typed a first name and no surname
    const captured = {
      id: PAYPAL_ORDER_ID,
      intent: 'CAPTURE',
      status: 'COMPLETED',
      payer: { name: { given_name: 'jOHN' }, email_address: 'buyer@example.com' },
      purchase_units: [{
        custom_id: CUSTOM_ID,
        amount: { currency_code: 'USD', value: '4.99' },
        payments: { captures: [{ id: CAPTURE_ID, status: 'COMPLETED', amount: { currency_code: 'USD', value: '4.99' } }] },
      }],
    };
    const envelope = {
      id: EVENT_ID,
      event_type: 'CHECKOUT.ORDER.APPROVED',
      resource: { id: PAYPAL_ORDER_ID, status: 'APPROVED', purchase_units: [{ custom_id: CUSTOM_ID }] },
    };
    const parsed = paypalWebhook.parseWebhook({ body: envelope });
    const calls = [];

    const { store } = await withPayPalRequest(requestReturning({ [`/v2/checkout/orders/${PAYPAL_ORDER_ID}/capture`]: captured }, calls), () => runTrigger({
      uid: parsed.uid,
      orderId: ORDER_ID,
      resourceId: parsed.resourceId,
      eventId: EVENT_ID,
      eventType: parsed.eventType,
      resourceType: parsed.resourceType,
      category: parsed.category,
      provider: 'paypal',
      raw: envelope,
      seed: { [`users/${UID}`]: { auth: { uid: UID } } },
    }));

    const event = store.get(`payments-webhooks/${EVENT_ID}`);

    assert.strictEqual(event.status, 'completed', `the event completes, got ${event.status}: ${event.error || 'no error'}`);
    assert.deepStrictEqual(store.get(`users/${UID}`).personal.name, { first: 'John', last: null });
  });
});
