/**
 * Test: Payment Journey: chargeback → forced cancel, the one payment path that
 * takes access away without the customer asking.
 *
 * The dispute pipeline's TEST provider (events/firestore/payments-disputes/
 * providers/test.js) matches against the emulator's own records and issues the
 * cancel by writing the `customer.subscription.deleted` event Stripe's cancel
 * produces. Everything else is real: the alert door, the dispute trigger, the
 * webhook pipeline, the transition table. The chain: alert in → charge matched →
 * refund + cancel issued → subscription webhook processed → subscriber back on
 * basic, no access.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps } = require('@omega.js/backend/test');
const { readCaptured } = require('../../../dist/test/utils/email-capture.js');

const PERSONA = 'journey-payments-dispute';

// The card the test dispute provider issues against, and the card an alert has to
// name to match anything at all
const CARD = '4242';

describe('Payment journey: chargeback alert → refund + forced cancel via the test dispute provider', () => {
  const state = {};
  const step = steps();

  test('setup-paid-subscription', step(async (t) => {
    const { http, accounts, firestore, config, payments } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);

    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    state.uid = accounts[PERSONA].uid;
    state.email = accounts[PERSONA].email;
    state.paidProductId = paidProduct.id;
    state.product = payments.products[paidProduct.id];

    const response = await http.as(PERSONA).post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: state.product.frequency,
    });

    assertSuccess(response, 'Intent should succeed');
    state.orderId = response.data.orderId;

    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.uid}`);
      assert.ok(userDoc?.subscription?.product?.id === paidProduct.id);
    }, { timeout: 20000, interval: 500 });

    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.status, 'active', 'The subscriber starts active');
    assert.strictEqual(userDoc.subscription.product.id, paidProduct.id, `The subscriber starts on ${paidProduct.id}`);

    state.subscriptionId = userDoc.subscription.payment.resourceId;
    state.unitAmount = userDoc.subscription.payment.unitAmount;
  }));

  test('an-alert-that-matches-nothing-is-recorded-as-no-match', step(async (t) => {
    const { http, firestore, config } = await emulator();
    // The branch that must stay reachable: an alert whose amount belongs to no
    // subscriber matches nothing, refunds nothing, and cancels nothing. A
    // dispute pipeline that force-cancelled on a near miss would be worse than
    // one that did nothing.
    const alertId = `_test-dispute-nomatch-${Date.now()}`;

    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${config.webhookKey}`, {
      id: alertId,
      card: `411111111111${CARD}`,
      cardBrand: 'visa',
      amount: (state.unitAmount + 12345) / 100,
      transactionDate: new Date().toISOString().split('T')[0],
      processor: 'test',
      customerEmail: state.email,
    });

    assertSuccess(response, 'The alert door should accept it');
    assert.strictEqual((await firestore.get(`payments-disputes/${alertId}`)).owner, null, 'It is nobody\'s from the first write on');

    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-disputes/${alertId}`);
      assert.ok(['no-match', 'resolved', 'failed'].includes(doc?.status));
    }, { timeout: 20000, interval: 500 });

    const dispute = await firestore.get(`payments-disputes/${alertId}`);

    assert.strictEqual(dispute.status, 'no-match', 'An amount nobody paid must not match a subscriber');
    assert.strictEqual(dispute.owner, null, 'So it stays nobody\'s');
    assert.strictEqual(dispute.actions.refund, 'skipped', 'Nothing is refunded on a miss');
    assert.strictEqual(dispute.actions.cancel, 'skipped', 'And nothing is cancelled on a miss');

    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.status, 'active', 'The subscriber is untouched by an alert that matched nothing');
    assert.strictEqual(userDoc.subscription.product.id, state.paidProductId, 'And keeps their plan');
  }));

  test('the-real-alert-matches-the-charge', step(async (t) => {
    const { http, firestore, config } = await emulator();
    state.alertId = `_test-dispute-${Date.now()}`;

    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${config.webhookKey}`, {
      id: state.alertId,
      card: `411111111111${CARD}`,
      cardBrand: 'visa',
      // An alert names its amount in dollars and cents
      amount: state.unitAmount / 100,
      transactionDate: new Date().toISOString().split('T')[0],
      processor: 'test',
      alertType: 'alert.created',
      customerEmail: state.email,
      reasonCode: 'fraudulent',
    });

    assertSuccess(response, 'The alert door should accept it');

    await t.waitFor(async () => {
      const doc = await firestore.get(`payments-disputes/${state.alertId}`);
      assert.ok(['resolved', 'no-match', 'failed'].includes(doc?.status));
    }, { timeout: 20000, interval: 500 });

    const dispute = await firestore.get(`payments-disputes/${state.alertId}`);

    assert.strictEqual(dispute.status, 'resolved', `The dispute should resolve, got ${dispute.status}: ${dispute.error || 'no error'}`);
    assert.strictEqual(dispute.owner, state.uid, 'It matched the right subscriber');
    assert.strictEqual('uid' in dispute.match, false, 'Who is named there alone');
    assert.strictEqual(dispute.match.subscriptionId, state.subscriptionId, 'And their live subscription');
    assert.deepStrictEqual([dispute.alert.unitAmount, dispute.alert.currency], [state.unitAmount, 'USD'], 'Its record holds the amount as the subscription does');
    assert.deepStrictEqual([dispute.match.amountRefunded, dispute.match.currency], [state.unitAmount, 'USD'], 'And what went back the same way');
    assert.strictEqual(dispute.actions.refund, 'success', 'The disputed charge is refunded');
    assert.strictEqual(dispute.actions.cancel, 'success', 'And the subscription is cancelled');
    assert.deepStrictEqual(dispute.errors, [], 'With nothing left over');
  }));

  test('the-mail-to-the-brand-names-the-matched-subscriber', step(async (t) => {
    const { omega } = await emulator();

    // The trigger mails after it saved the match
    const mail = await t.waitFor(() => {
      const found = readCaptured(omega).find(({ subject }) => subject.includes(state.alertId));
      assert.ok(found, 'the brand hears of the dispute');
      return found;
    }, { timeout: 20000, interval: 500 });

    assert.ok(mail.summary.includes(state.uid), mail.summary);
  }));

  test('the-cancel-goes-through-the-webhook-pipeline', step(async (t) => {
    const { firestore } = await emulator();
    // The cancel is issued as the provider event a real cancel produces, so the
    // pipeline revokes access the way a customer's own cancellation does. One
    // equality filter and a JS narrow: a second `where` would need a composite
    // index this query has no business asking a brand to deploy.
    const webhook = await t.waitFor(async () => {
      const snapshot = await firestore.collection('payments-webhooks')
        .where('owner', '==', state.uid)
        .get();

      const webhook = snapshot.docs
        .map(d => d.data())
        .find(d => d.event?.type === 'customer.subscription.deleted' && d.status === 'completed');
      assert.ok(webhook, 'the forced cancel webhook completes');
      return webhook;
    }, { timeout: 20000, interval: 500 });

    assert.strictEqual(webhook.transition, 'subscription-cancelled', 'The forced cancel lands on the cancellation transition, like any other');
    assert.strictEqual(webhook.provider, 'test', 'It came through the pipeline as a provider event');
  }));

  test('the-subscriber-loses-access', step(async (t) => {
    const { firestore } = await emulator();
    await t.waitFor(async () => {
      const doc = await firestore.get(`users/${state.uid}`);
      assert.ok(doc?.subscription?.status === 'cancelled');
    }, { timeout: 20000, interval: 500 });

    const userDoc = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(userDoc.subscription.status, 'cancelled', 'A chargeback ends the subscription outright: no term to serve out');
    assert.strictEqual(userDoc.subscription.cancellation.pending, false, 'Nothing is left pending: the cancel already happened');

    const orderDoc = await firestore.get(`payments-orders/${state.orderId}`);

    assert.strictEqual(orderDoc.unified.status, 'cancelled', 'The order mirrors it');
  }));
});
