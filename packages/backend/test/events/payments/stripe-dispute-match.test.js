/**
 * Test: a Stripe dispute alert finds the charge it names, and that charge's subscription.
 *
 * In the stated API version a charge names no invoice and an invoice no subscription,
 * so the dispute provider reaches the subscription through the charge's invoice
 * (invoiceOfCharge). A subscription's chargeback refunds the charge and cancels the
 * subscription; a one-time purchase's refunds the charge and cancels nothing.
 *
 * The real dispute trigger runs over a Firestore of the case's own (_own-firestore.js);
 * Stripe's answers are the one stand-in (_webhook-harness.js's stripeAccount).
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-disputes/on-write.js'));
const { stripeAccount, withStripe, CONFIG } = require('../../lib/_webhook-harness.js');
const { subscriptionItems } = require('../../../dist/omega/libraries/payment/providers/test.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { meetAtReads } = require('../../lib/_firestore-faults.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');

const UID = '_test-dispute-match-uid';
const EMAIL = '_test.dispute-match@example.com';
const SUBSCRIPTION_ID = 'sub_test_dispute_match';
const INVOICE_ID = 'in_test_dispute_match';
const CHARGE_ID = 'ch_test_dispute_match';
const INTENT_ID = 'pi_test_dispute_match';
const CUSTOMER_ID = 'cus_test_dispute_match';
const ALERT_ID = '_test-dispute-match-alert';

/** The buyer, as the checkout made the customer a charge names */
const CUSTOMERS = [{ id: CUSTOMER_ID, email: EMAIL, metadata: { uid: UID } }];

/** The disputed charge: 9.99 on a Visa ending 4242, made today */
function disputedCharge(metadata) {
  return {
    id: CHARGE_ID,
    amount: 999,
    amount_refunded: 0,
    currency: 'usd',
    created: Math.floor(Date.now() / 1000),
    status: 'succeeded',
    paid: true,
    refunded: false,
    disputed: false,
    customer: CUSTOMER_ID,
    payment_intent: INTENT_ID,
    billing_details: { email: EMAIL },
    payment_method_details: { type: 'card', card: { last4: '4242', brand: 'visa' } },
    metadata: metadata,
  };
}

/** The account of a subscriber whose subscription's latest invoice was paid by the disputed charge */
function subscriptionAccount() {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return stripeAccount({
    subscriptions: [{
      id: SUBSCRIPTION_ID,
      status: 'active',
      metadata: { uid: UID },
      start_date: nowUNIX,
      latest_invoice: INVOICE_ID,
      items: subscriptionItems({ product: '_test_premium', interval: 'month', periodStart: nowUNIX, periodEnd: nowUNIX + 30 * 86400 }),
    }],
    invoices: [{
      id: INVOICE_ID,
      status: 'paid',
      billing_reason: 'subscription_create',
      amount_paid: 999,
      parent: { type: 'subscription_details', subscription_details: { subscription: SUBSCRIPTION_ID, metadata: { uid: UID } } },
      payments: [{ status: 'paid', amount_paid: 999, payment: { type: 'payment_intent', payment_intent: INTENT_ID } }],
    }],
    charges: [disputedCharge({})],
    customers: CUSTOMERS,
  });
}

/** The account of a one-time buyer: no invoice lists the charge's PaymentIntent */
function oneTimeAccount() {
  return stripeAccount({ charges: [disputedCharge({ uid: UID, orderId: '5400-5400-5400', productId: 'credits' })], customers: CUSTOMERS });
}

/** The alert the dispute-alert route saved, as Chargeblast sends an `alert.created` */
function pendingDispute(transactionDate = new Date().toISOString().split('T')[0]) {
  return {
    id: ALERT_ID,
    provider: 'chargeblast',
    status: 'pending',
    alert: {
      id: ALERT_ID,
      card: { last4: '4242', brand: 'visa' },
      amount: 9.99,
      transactionDate,
      provider: 'stripe',
      alertType: 'alert.created',
      customerEmail: EMAIL,
      chargeId: null,
      paymentIntentId: null,
      stripeUrl: null,
      reasonCode: 'fraudulent',
      subprovider: null,
      isRefunded: false,
    },
    raw: { id: ALERT_ID },
  };
}

/** The subscriber's doc, on the subscription the charge paid */
function subscriber() {
  return {
    auth: { uid: UID, email: EMAIL },
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      payment: { provider: 'stripe', resourceId: SUBSCRIPTION_ID, frequency: 'monthly', price: 9.99 },
    },
  };
}

/**
 * Run the real dispute trigger over the pending alert, Stripe answering from `stripe`; `deliveries`
 * is how often Google hands the one event over, all at the same moment
 * @returns {Promise<{ dispute: object, calls: object[] }>} The alert as it was left, and every line written
 */
async function runDispute(stripe, { transactionDate, deliveries = 1 } = {}) {
  const dispute = pendingDispute(transactionDate);
  const own = await ownFirestore({
    docs: { [`payments-disputes/${ALERT_ID}`]: dispute, [`users/${UID}`]: subscriber() },
    authUids: [UID],
  });
  const { ctx, calls } = ownContext(ownOmega({ config: CONFIG, admin: own.admin }));

  if (deliveries > 1) meetAtReads(own.admin, deliveries, [`payments-disputes/${ALERT_ID}`]);

  await withStripe(stripe, () => Promise.all(Array.from({ length: deliveries }, () => onWrite({
    ctx,
    change: { before: { data: () => undefined, exists: false }, after: { data: () => dispute, exists: true } },
    context: { params: { alertId: ALERT_ID } },
  }))));

  return { dispute: (await own.all()).get(`payments-disputes/${ALERT_ID}`), calls };
}

/** Whether each refund Stripe was asked for names the disputed charge, by its id or its PaymentIntent's */
const refundsOfTheCharge = (stripe) => stripe.called('refunds.create').map(({ args: [params] }) => params.charge === CHARGE_ID || params.payment_intent === INTENT_ID);

describe('A Stripe dispute alert reaches the charge and the subscription behind it', () => {
  test('an alert naming a subscription\'s charge refunds that charge and cancels that subscription', async () => {
    const stripe = subscriptionAccount();
    const { dispute } = await runDispute(stripe);

    assert.strictEqual(dispute.status, 'resolved', `the alert is resolved, got ${dispute.status}: ${dispute.error || 'no error'}`);
    assert.strictEqual(dispute.match?.subscriptionId, SUBSCRIPTION_ID, 'the match names the subscription the charge\'s invoice belongs to');
    assert.deepStrictEqual(refundsOfTheCharge(stripe), [true], 'the disputed charge is refunded, once');
    assert.deepStrictEqual(stripe.called('subscriptions.cancel').map((call) => call.args[0]), [SUBSCRIPTION_ID], 'and its subscription cancelled');
    assert.strictEqual(dispute.actions.cancel, 'success', 'which the alert records');
  });

  test('every line after the charge is found names its account: the refund\'s, the cancellation\'s and the mail\'s', async () => {
    const { calls } = await runDispute(subscriptionAccount());
    const since = calls.slice(calls.findIndex(({ line }) => line.startsWith('Matched charge=')) + 1);

    for (const part of ['Refund success', 'Subscription cancelled', 'Email.send():', `Dispute ${ALERT_ID} resolved`]) {
      assert.ok(since.some(({ line }) => line.includes(part)), `a line says "${part}": ${since.map(({ line }) => line).join('\n')}`);
    }
    assert.deepStrictEqual(since.filter(({ uid }) => uid !== UID).map(({ line }) => line), []);
  });

  test('an alert for a one-time purchase refunds the charge and cancels nothing', async () => {
    const stripe = oneTimeAccount();
    const { dispute } = await runDispute(stripe);

    assert.strictEqual(dispute.status, 'resolved', `the alert is resolved, got ${dispute.status}: ${dispute.error || 'no error'}`);
    assert.deepStrictEqual(refundsOfTheCharge(stripe), [true], 'the disputed charge is refunded, once');
    assert.strictEqual(dispute.actions.refund, 'success', 'which the alert records');
    assert.deepStrictEqual(stripe.called('subscriptions.cancel'), [], 'there is no subscription to cancel');
    assert.notStrictEqual(dispute.actions.cancel, 'success', 'and the alert records none');
  });

  test('an alert whose event is handed over twice at once is worked off once', async () => {
    const stripe = subscriptionAccount();
    const { dispute } = await runDispute(stripe, { deliveries: 2 });

    assert.strictEqual(dispute.status, 'resolved', `the alert is resolved, got ${dispute.status}: ${dispute.error || 'no error'}`);
    assert.strictEqual(refundsOfTheCharge(stripe).length, 1, 'Stripe is asked for one refund');
    assert.strictEqual(stripe.called('subscriptions.cancel').length, 1, 'and for one cancellation');
  });

  test('the charge search spans two UTC days either side of the transaction date, wherever the machine sits', async (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'Pacific/Kiritimati' }));
    const stripe = oneTimeAccount();

    await runDispute(stripe, { transactionDate: '2026-01-10' });

    assert.deepStrictEqual(stripe.called('charges.search').map(({ args: [params] }) => params.query), [
      'amount:999 AND created>1767830400 AND created<1768176000',
    ], 'from 2026-01-08T00:00:00Z to 2026-01-12T00:00:00Z, never midnight at UTC+14');
  });
});
