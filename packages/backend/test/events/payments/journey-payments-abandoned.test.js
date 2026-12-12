/**
 * Test: Payment Journey — abandoned checkout leaves no account residue
 *
 * The most common checkout outcome is that nothing happens: a session is created,
 * the customer closes the tab, and the provider never sends an event because none
 * occurred. Every OTHER payment test drives an event through the pipeline, so the
 * one state nothing covered was the state where the pipeline never runs at all
 * ([#212](https://github.com/Omega-JS-Stack/omega/issues/212)).
 *
 * What it must leave behind is exactly one thing — the pending intent, which is
 * what the abandoned-cart lane and any later reconciliation read. What it must NOT
 * leave behind is anything that looks like a purchase: no order, no subscription
 * change, no product, no name auto-filled off a payment resource, no claimed
 * trial. A customer who considered buying and did not is indistinguishable from
 * one who never opened the page.
 *
 * `simulate: 'abandon'` is the test provider's shape for it — the session comes
 * back and no webhook is fired. Real providers drop `simulate` at their
 * destructuring boundary, the same way they drop `'decline'`.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, steps, happensWithin } = require('@omega.js/backend/test');
const PERSONA = 'journey-payments-abandoned';

describe('Payment journey: an abandoned checkout leaves a pending intent and nothing else', () => {
  const state = {};
  const step = steps();

  test('the-checkout-opens', step(async (t) => {
    const { http, accounts, firestore, config, payments } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.prices);

    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    state.uid = accounts[PERSONA].uid;
    state.paidProductId = paidProduct.id;
    state.product = payments.products[paidProduct.id];

    // What the account looked like before anyone opened a checkout
    state.before = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(state.before.subscription.product.id, 'basic', 'The persona starts on basic');

    const response = await http.as(PERSONA).post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: state.product.frequency,
      simulate: 'abandon',
    });

    assertSuccess(response, 'An abandoned checkout still opens: the session is created either way');
    assert.ok(response.data.orderId, 'And it is issued an order id to be reconciled by');

    state.orderId = response.data.orderId;
  }));

  test('the-intent-is-the-only-thing-left-behind', step(async () => {
    const { firestore } = await emulator();
    // The route writes the intent before it calls the provider, so it is there once
    // the checkout answers; any webhook a provider fired would land later, which
    // the two steps below watch for.
    const intent = await firestore.get(`payments-intents/${state.orderId}`);

    assert.ok(intent, 'The intent doc is written: it is what the abandoned-cart lane reconciles from');
    assert.strictEqual(intent.status, 'pending', 'And it stays pending: nothing completed it');
    assert.strictEqual(intent.metadata?.completed, undefined, 'Nothing stamped it completed either: that slot is opened by the pipeline, which never ran');
    assert.strictEqual(intent.owner, state.uid, 'It knows whose checkout it was');
    assert.strictEqual(intent.simulate, undefined, 'The simulation flag is request-only and never persisted');
  }));

  test('no-order-was-minted', step(async (t) => {
    const { firestore } = await emulator();

    // A fired webhook's pipeline writes its order seconds after the checkout, so the window outlasts that
    const minted = await happensWithin(t, async () => assert.ok(await firestore.exists(`payments-orders/${state.orderId}`), 'no order yet'), { timeout: 10000, interval: 200 });

    assert.strictEqual(minted, false, 'An order is a record of a purchase, and an abandoned checkout made none');
  }));

  test('the-account-is-exactly-as-it-was', step(async () => {
    const { firestore } = await emulator();
    const after = await firestore.get(`users/${state.uid}`);

    assert.strictEqual(after.subscription.product.id, 'basic', 'The customer is still on basic');
    assert.strictEqual(after.subscription.status, state.before.subscription.status, 'Their status is untouched');
    assert.strictEqual(after.subscription.payment?.resourceId, state.before.subscription.payment?.resourceId, 'No subscription resource was attached to them');
    assert.ok(!after.subscription.trial?.claimed, 'And no trial was claimed by opening a checkout');

    assert.deepStrictEqual(after.roles, state.before.roles, 'No role changed');
    assert.strictEqual(after.personal?.name?.first, state.before.personal?.name?.first, 'No name was auto-filled: that happens off a payment resource, and there was no payment');
  }));

  test('no-webhook-was-ever-recorded-for-this-order', step(async (t) => {
    const { firestore } = await emulator();
    // By owner alone: the route saves a webhook pending with its owner, and only
    // the trigger stamps its orderId later, so an orderId narrow misses one in flight.
    // The persona is this suite's own, so any webhook it owns came from this checkout.
    const owned = async () => (await firestore.collection('payments-webhooks').where('owner', '==', state.uid).get()).docs.map(d => d.id);

    const recorded = await happensWithin(t, async () => assert.notDeepStrictEqual(await owned(), [], 'no webhook yet'), { timeout: 3000, interval: 200 });

    assert.strictEqual(recorded, false, 'An abandoned checkout produces no provider event at all');
  }));
});
