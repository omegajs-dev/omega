/**
 * Test: provider extractResource(): each library names its own webhook envelope
 *
 * The webhook trigger reads the resource out of the event it received to name what
 * the event is ABOUT: the orderId a failed event belongs to, and the body the test
 * provider answers its own lookups from. Each library names its own shape (Stripe's
 * `data.object`, Chargebee's `content.<type>`, PayPal's `resource`), and these assert
 * the shape against the real fixtures each provider's route parser already reads.
 *
 * What the envelope must NEVER do is drive state: that comes from the provider's own
 * lookup.
 */
const Stripe = require('../../../dist/omega/libraries/payment/providers/stripe.js');
const PayPal = require('../../../dist/omega/libraries/payment/providers/paypal.js');
const Chargebee = require('../../../dist/omega/libraries/payment/providers/chargebee.js');
const Coinbase = require('../../../dist/omega/libraries/payment/providers/coinbase.js');
const Test = require('../../../dist/omega/libraries/payment/providers/test.js');

const chargebeeSubscriptionCreated = require('../../fixtures/chargebee/webhook-subscription-created.json');
const chargebeeInvoiceOneTime = require('../../fixtures/chargebee/invoice-one-time.json');
const stripeCheckoutSession = require('../../fixtures/stripe/checkout-session-completed.json');
const coinbaseChargeConfirmed = require('../../fixtures/coinbase/charge-confirmed.json');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

// Stripe's fixtures are bare resources: a webhook wraps one in the event envelope
const stripeEvent = { id: 'evt_test_session', type: 'checkout.session.completed', data: { object: stripeCheckoutSession } };

describe('Provider extractResource() envelope shapes', () => {
  test('stripe-reads-data-object', async () => {
    const resource = Stripe.extractResource(stripeEvent);

    assert.strictEqual(resource.id, stripeCheckoutSession.id, 'Stripe nests its resource at data.object');
  });

  test('test-provider-reads-stripes-envelope', async () => {
    // The test provider BUILDS Stripe-shaped payloads, so it reads the Stripe
    // envelope; every journey runs on this provider
    const resource = Test.extractResource(stripeEvent);

    assert.strictEqual(resource.id, stripeCheckoutSession.id, 'The test provider speaks Stripe, envelope included');
    assert.strictEqual(Test.extractResource({ id: 'evt_empty' }), null, 'And answers nothing the same way Stripe does');
  });

  test('paypal-reads-resource', async () => {
    const raw = { id: 'WH-TEST', event_type: 'BILLING.SUBSCRIPTION.ACTIVATED', resource: { id: 'I-TEST', status: 'ACTIVE' } };
    const resource = PayPal.extractResource(raw);

    assert.strictEqual(resource.id, 'I-TEST', 'PayPal carries its resource at the top-level resource key');
  });

  test('coinbase-reads-the-data-inside-its-event-key', async () => {
    // Coinbase Commerce nests its charge two deep: the delivery envelope
    // wraps an EVENT, and the charge is that event's data
    const charge = Coinbase.extractResource(coinbaseChargeConfirmed);

    assert.strictEqual(charge.id, coinbaseChargeConfirmed.event.data.id, 'Coinbase carries its charge at event.data');
    assert.strictEqual(Coinbase.extractResource({ id: 'delivery_only' }), null, 'And answers nothing the same way its siblings do');
  });

  test('chargebee-reads-the-content-key-of-the-event', async () => {
    const subscription = Chargebee.extractResource(chargebeeSubscriptionCreated);

    assert.strictEqual(subscription.id, chargebeeSubscriptionCreated.content.subscription.id, 'A subscription event resolves content.subscription');
    assert.strictEqual(subscription.object, 'subscription', 'The resolved resource is the subscription, not the invoice beside it');
  });

  test('chargebee-falls-to-the-invoice-when-there-is-no-subscription', async () => {
    // The one-time lane: invoice_generated for a non-recurring invoice carries no
    // subscription at all, the same precedence parseWebhook categorizes on
    const raw = { id: 'ev_cb_invoice_001', event_type: 'invoice_generated', content: { invoice: chargebeeInvoiceOneTime, customer: { id: 'cb_cust_001' } } };
    const resource = Chargebee.extractResource(raw);

    assert.strictEqual(resource.id, chargebeeInvoiceOneTime.id, 'An invoice-only event resolves content.invoice');
  });

  test('an-envelope-with-no-resource-extracts-nothing', async () => {
    assert.strictEqual(Chargebee.extractResource({ id: 'ev_empty', content: {} }), null, 'Chargebee: no content key, nothing to fall back to');
    assert.strictEqual(Stripe.extractResource({ id: 'evt_empty' }), null, 'Stripe: no data.object, nothing to fall back to');
    assert.strictEqual(PayPal.extractResource({ id: 'WH-empty' }), null, 'PayPal: no resource, nothing to fall back to');
  });
});
