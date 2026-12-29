/**
 * Test: the payment pipeline against REAL Stripe test-mode events
 *
 * The opt-in lane's one suite: real objects created in a test account, real
 * deliveries, real signatures, forwarded into the local emulator by `stripe
 * listen`. It is UNREACHABLE without `npx omega test --lane=stripe-live`: see
 * src/cli/commands/test-lanes/stripe-live.js for the gate. What only THIS lane can prove: the signature boundary end to end (Stripe
 * signs, the route verifies with the secret `stripe listen` minted); the events
 * with no other way in (a dispute, a failed renewal); and that the fixtures a
 * brand's catalogue needs resolve in the Stripe account.
 */

const assert = require('node:assert/strict');
const { describe, test, steps, emulator, assertError, CASE_TIMEOUT, SPAWN_TIMEOUT, LANE_ENV } = require('@omega.js/backend/test');

const PERSONA = 'basic';
const LANE_SHUT = 'the stripe-live lane is not open';
const laneOpen = () => process.env[LANE_ENV] === 'stripe-live';

describe('Stripe LIVE lane: real test-mode events through the real webhook door', () => {
  const step = steps();

  test('the-lane-is-really-open', step(async (t) => {
    // The gate already answered before the runner booted; this is the child's
    // half of it, so a suite that somehow got discovered without the lane
    // skips rather than firing real API calls.
    if (!laneOpen()) {
      t.skip(LANE_SHUT);
      return;
    }

    assert.ok(process.env.STRIPE_CLI_PATH, 'the lane hands down the Stripe CLI it found, which is what fires the triggers');
  }));

  test('every-configured-price-resolves-in-the-stripe-account', step(async (t) => {
    if (!laneOpen()) {
      t.skip(LANE_SHUT);
      return;
    }

    const { config } = await emulator();
    // The check a brand actually needs: resolvePriceId() is what stands
    // between a config price and a checkout, and it matches on interval,
    // currency and amount to the cent. The lane created these fixtures on the way
    // in, so a failure here means the catalogue and the account disagree.
    const StripeLib = require('../../dist/omega/libraries/payment/providers/stripe.js');
    const products = (config.payment?.products || []).filter((p) => p.id !== 'basic' && p.unitAmount && !p.archived);

    assert.ok(products.length > 0, 'the brand configures at least one paid product to resolve');

    for (const product of products) {
      const type = product.type;

      for (const frequency of Object.keys(product.unitAmount)) {
        const priceId = await StripeLib.resolvePriceId(product, type, frequency, { currency: config.payment.currency });

        assert.ok(`${priceId}`.startsWith('price_'), `${product.id}/${frequency} should resolve to a Stripe price, got ${priceId}`);
      }
    }
  }));

  test('a-real-signed-delivery-is-accepted-and-processed', { timeout: CASE_TIMEOUT + SPAWN_TIMEOUT }, step(async (t) => {
    if (!laneOpen()) {
      t.skip(LANE_SHUT);
      return;
    }

    const { accounts, firestore } = await emulator();
    const { trigger } = require('../../dist/cli/commands/test-lanes/stripe-live.js');
    const uid = accounts[PERSONA].uid;
    const before = await firestore.collection('payments-webhooks').where('owner', '==', uid).get();
    const seen = new Set(before.docs.map((d) => d.id));

    // Stripe's own fixture subscription carries no metadata.uid, and the
    // pipeline refuses an event it cannot attribute, so the trigger puts one
    // on, which is exactly what a real checkout does.
    await trigger({
      apiKey: process.env.STRIPE_SECRET_KEY,
      event: 'customer.subscription.created',
      overrides: [`subscription:metadata.uid=${uid}`],
    });

    // The delivery has to travel Stripe, CLI, hosting, route, Firestore, and the
    // route only stores it AFTER verifying Stripe's signature. A doc appearing
    // at all is the proof the boundary accepted a real delivery.
    let stored = null;
    await t.waitFor(async () => {
      const snapshot = await firestore.collection('payments-webhooks').where('owner', '==', uid).get();
      stored = snapshot.docs.map((d) => d.data()).find((d) => !seen.has(d.id) && d.provider === 'stripe') || null;
      assert.ok(stored, 'a new stripe delivery is stored for the persona');
    }, { timeout: 90000, interval: 1000 });

    assert.strictEqual(stored.provider, 'stripe', 'the delivery came from the real provider, not the test one');
    assert.strictEqual(stored.event.category, 'subscription', 'and it was categorized as a subscription event');
    assert.ok(stored.raw?.id?.startsWith('evt_'), `the stored payload is Stripe's own event, got ${stored.raw?.id}`);
  }));

  test('a-forged-signature-is-refused-at-the-door', step(async (t) => {
    if (!laneOpen()) {
      t.skip(LANE_SHUT);
      return;
    }

    const { http, config } = await emulator();
    // The other half of the boundary, and the half only this lane can ask:
    // with a REAL endpoint secret configured, an unsigned delivery carrying a
    // correct `?key=` must still be refused. Everywhere else this case is
    // skipped, because no secret is configured to verify against.
    const response = await http.as('none').post(`omega/payments/webhook?provider=stripe&key=${config.webhookKey}`, {
      id: `evt_test_forged_${Date.now()}`,
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_forged', object: 'subscription', status: 'canceled' } },
    });

    assertError(response, 401, 'an unsigned delivery must be refused');
  }));
});
