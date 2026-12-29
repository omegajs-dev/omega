/**
 * Test: POST /payments/winback: the cancel-flow save offer's apply path.
 * Accepting discounts the next cycle instead of ending the subscription; the
 * offer is the brand's (`payment.winback`), so the suite reads its resolution.
 *
 * Two layers: the wire guards and the happy path over `http.as(...)`, and the
 * per-subscription guards and the capability gate through DIRECT handler calls
 * (the _route-harness technique). The offer is claimed ONCE, on
 * payments-orders/{orderId}.requests.winback. EVERY refusal carries a branchable
 * code on `omega-properties`: the client pitches off the account alone, so a
 * refusal it cannot name leaves a dialog armed for a retry that never succeeds.
 */
const { buildUser, recordingResponse } = require('../../../lib/_route-harness.js');
const { stamp } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega } = require('../../../lib/_own-omega.js');
const winback = require('../../../../dist/omega/libraries/payment/winback.js');

const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/winback/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
const { User } = require('../../../../dist/omega/helpers/account.js');
const Context = require('../../../../dist/omega/context.js');

function providerModule(name) {
  return require(`../../../../dist/omega/routes/payments/winback/providers/${name}.js`);
}

const YEAR = 365 * 24 * 60 * 60;

/**
 * A paying subscriber the offer can be made to.
 *
 * @param {object} omega - The Omega instance
 * @param {object} options - uid, product, provider, resourceId, and the state overrides
 */
function subscriber(omega, { uid, product, provider, resourceId, orderId, pending, trial, status, unitAmount, currency }) {
  const lastYearUNIX = Math.floor(Date.now() / 1000) - YEAR;
  const nextMonthUNIX = Math.floor(Date.now() / 1000) + (30 * 24 * 60 * 60);

  return buildUser({
    auth: { uid: uid, email: `${uid}@example.com` },
    roles: {},
    subscription: {
      product: { id: product.id, name: product.name || product.id },
      status: status === undefined ? 'active' : status,
      cancellation: { pending: pending === true },
      expires: stamp(nextMonthUNIX),
      ...(trial
        ? { trial: { claimed: true, expires: stamp(nextMonthUNIX) } }
        : {}),
      payment: {
        provider: provider === undefined ? 'test' : provider,
        resourceId: resourceId === undefined ? 'sub_test_winback_guard' : resourceId,
        orderId: orderId === undefined ? null : orderId,
        frequency: 'monthly',
        ...(currency ? { unitAmount, currency } : {}),
        startDate: stamp(lastYearUNIX),
      },
    },
  });
}

/**
 * A direct call with the `omega-properties` header captured: the
 * branchable half of a 4xx rides that header, so a test asserting a CODE reads
 * it (plan.test.js's technique, for the same gate).
 *
 * @returns {Promise<{ sent: object, properties: object|null }>}
 */
async function acceptOfferReadingProperties(omega, user, settings) {
  const res = recordingResponse();
  const headers = {};

  res.header = (key, value) => {
    headers[key] = value;
    return res;
  };
  res.get = (key) => headers[key];

  const req = { method: 'POST', headers: { 'content-type': 'application/json' }, query: {}, body: {} };
  const ctx = new Context(omega, { req, res }, { functionName: 'payments-winback' });

  await handler({ ctx, omega, user, data: { confirmed: true, ...(settings || {}) } });

  return {
    sent: res.sent,
    properties: headers['omega-properties'] ? JSON.parse(headers['omega-properties']) : null,
  };
}

/** Run the thunk with the brand's save offer replaced, restoring it after. */
async function withOffer(omega, winbackConfig, fn) {
  const payment = omega.config.payment;
  const original = payment.winback;

  if (winbackConfig === null) delete payment.winback;
  else payment.winback = winbackConfig;

  try {
    return await fn();
  } finally {
    if (original === undefined) delete payment.winback;
    else payment.winback = original;
  }
}

// The paid subscription product the offer is made against.
function paidProduct(t, config) {
  const paid = (config.payment?.products || []).find((p) => p.id !== 'basic' && p.type === 'subscription' && p.unitAmount?.monthly);

  if (!paid) {
    t.skip('No paid subscription product with a monthly price configured in this brand');
    return null;
  }

  return paid;
}

describe('Payment winback endpoint: the save offer apply path', () => {
  // ─── the wire guards ───
  test('rejects-unauthenticated', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/winback', {
      confirmed: true,
    });

    assertError(response, 401, 'Should reject unauthenticated request');
  });

  test('rejects-missing-confirmed', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/winback', {});

    assertError(response, 400, 'Should reject a request that confirms nothing');
  });

  test('rejects-basic-user', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/winback', {
      confirmed: true,
    });

    assertError(response, 400, 'Should reject a user with no paid subscription to keep');
  });

  // ─── the offer itself ───
  test('resolves-the-brand-offer-with-the-framework-default', async () => {
    const { omega } = await emulator();
    // The 50% default has ONE home (@omega.js/config). A brand that
    // configures nothing still has an offer, and it is that one.
    await withOffer(omega, null, async () => {
      const offer = winback.resolveOffer(omega.config);

      assert.strictEqual(offer.enabled, true, 'the offer is on by default');
      assert.strictEqual(offer.percent, 50, 'and it is 50% off');
      assert.strictEqual(offer.duration, 'once', 'for one cycle');

      const discount = winback.toDiscount(offer);

      assert.strictEqual(discount.valid, true, 'it hands downstream a validate()-shaped discount');
      assert.strictEqual(discount.code, 'WINBACK50', 'named for what it is');
      assert.strictEqual(discount.unitAmount, undefined, 'a percent offer declares no amount at all');
    });
  });

  test('refuses-when-the-brand-disabled-the-offer', async (t) => {
    const { omega, config } = await emulator();
    const product = paidProduct(t, config);
    if (!product) return;

    for (const winbackConfig of [{ enabled: false }, false]) {
      await withOffer(omega, winbackConfig, async () => {
        const user = subscriber(omega, { uid: '_test-winback-disabled', product });
        const { sent, properties } = await acceptOfferReadingProperties(omega, user);

        assert.strictEqual(sent.code, 400, `Should refuse an offer the brand turned off with ${JSON.stringify(winbackConfig)}`);
        assert.strictEqual(properties?.additional?.code, 'offer-disabled', 'the refusal carries a code the billing card can branch on');
      });
    }
  });

  test('refuses-an-unconfirmed-request', async (t) => {
    const { omega, config } = await emulator();
    const product = paidProduct(t, config);
    if (!product) return;
    const user = subscriber(omega, { uid: '_test-winback-unconfirmed', product });
    const { sent, properties } = await acceptOfferReadingProperties(omega, user, { confirmed: false });

    assert.strictEqual(sent.code, 400, 'Should refuse a request that confirms nothing');
    assert.strictEqual(properties?.additional?.code, 'confirmation-required', 'and says which refusal it was: the ONE code a retry can actually fix');
  });

  // ─── the per-subscription guards ───
  test('refuses-a-trial', async (t) => {
    const { omega, config } = await emulator();
    // A trial cancel ends access immediately and nothing has been
    // paid, so there is no next cycle to discount. The billing card gates
    // the same way, off the same rule.
    const product = paidProduct(t, config);
    if (!product) return;
    const user = subscriber(omega, { uid: '_test-winback-trial', product, trial: true });

    const { sent, properties } = await acceptOfferReadingProperties(omega, user);

    assert.strictEqual(sent.code, 400, 'Should refuse a subscription still inside its free trial');
    assert.strictEqual(properties?.additional?.code, 'trial-not-eligible', 'the refusal carries a code the billing card can branch on');
  });

  test('refuses-a-scheduled-cancellation', async (t) => {
    const { omega, config } = await emulator();
    const product = paidProduct(t, config);
    if (!product) return;
    const user = subscriber(omega, { uid: '_test-winback-pending', product, pending: true });

    const { sent, properties } = await acceptOfferReadingProperties(omega, user);

    assert.strictEqual(sent.code, 400, 'Should refuse when the cancellation is already scheduled');
    assert.strictEqual(properties?.additional?.code, 'cancellation-pending', 'the refusal carries the same code the plan switch refuses that state with');
  });

  test('refuses-a-suspended-subscription', async (t) => {
    const { omega, config } = await emulator();
    const product = paidProduct(t, config);
    if (!product) return;
    const user = subscriber(omega, { uid: '_test-winback-suspended', product, status: 'suspended' });

    const { sent, properties } = await acceptOfferReadingProperties(omega, user);

    assert.strictEqual(sent.code, 400, 'Should refuse a subscription that is not active');
    assert.strictEqual(properties?.additional?.code, 'no-active-subscription', 'the refusal carries a code the billing card can branch on');
  });

  test('refuses-missing-payment-details', async (t) => {
    const { omega, config } = await emulator();
    // An ADMIN-GRANTED or imported subscription is paid and active with no
    // provider details at all, and the client still pitches it: this refusal
    // needs a code as much as the capability gate does. HALF the details is
    // the same dead end, so each half is proven on its own.
    const product = paidProduct(t, config);
    if (!product) return;
    const halves = [
      { what: 'provider', provider: null, resourceId: 'sub_test_winback_guard' },
      { what: 'resourceId', provider: 'test', resourceId: null },
      { what: 'both', provider: null, resourceId: null },
    ];

    for (const { what, provider, resourceId } of halves) {
      const user = subscriber(omega, { uid: `_test-winback-no-${what}`, product, provider, resourceId });
      const { sent, properties } = await acceptOfferReadingProperties(omega, user);

      assert.strictEqual(sent.code, 400, `missing ${what}: Should refuse a subscription the route cannot reach a provider with`);
      assert.strictEqual(properties?.additional?.code, 'missing-payment-details', `missing ${what}: the refusal carries a code the billing card can branch on`);
    }
  });

  test('refuses-an-unknown-provider', async (t) => {
    const { omega, config } = await emulator();
    const product = paidProduct(t, config);
    if (!product) return;
    const user = subscriber(omega, { uid: '_test-winback-unknown', product, provider: 'not-a-provider' });

    const { sent, properties } = await acceptOfferReadingProperties(omega, user);

    assert.strictEqual(sent.code, 400, 'Should refuse a provider that does not exist');
    assert.strictEqual(properties?.additional?.code, 'unknown-provider', 'the refusal carries a code the billing card can branch on');
  });

  test('refuses-when-the-claim-has-nowhere-to-be-recorded', async (t) => {
    const { omega, config } = await emulator();
    // "Claimed once" needs a document to record the claim on. A subscription
    // with no orderId (dashboard-created, imported) has none, so the offer is
    // refused BEFORE dispatch rather than re-couponing on every cancel dialog.
    const product = paidProduct(t, config);
    if (!product) return;
    const user = subscriber(omega, { uid: '_test-winback-no-order', product });
    const provider = providerModule('test');
    const applied = [];
    const realApplyOffer = provider.applyOffer;

    provider.applyOffer = async (options) => applied.push(options);

    try {
      const { sent, properties } = await acceptOfferReadingProperties(omega, user);

      assert.strictEqual(sent.code, 400, 'Should refuse an offer whose claim cannot be recorded');
      assert.strictEqual(properties?.additional?.code, 'offer-not-claimable', 'the refusal carries a code the billing card can branch on');
      assert.strictEqual(applied.length, 0, 'and nothing reached the provider');
    } finally {
      provider.applyOffer = realApplyOffer;
    }
  });

  test('refuses-a-second-claim-with-a-branchable-code', async (t) => {
    const { firestore, omega, config } = await emulator();
    // The offer is claimed ONCE, and a past claimant who opens the cancel
    // dialog again is pitched it anyway (the client reads the account, not
    // the order doc), so the refusal carries a code the billing card branches on.
    const product = paidProduct(t, config);
    if (!product) return;
    const orderId = '_test-winback-claimed-order';
    const user = subscriber(omega, { uid: '_test-winback-claimed', product, orderId });
    const provider = providerModule('test');
    const applied = [];
    const realApplyOffer = provider.applyOffer;

    // The first claim, written where the route records it
    await firestore.set(`payments-orders/${orderId}`, {
      requests: {
        winback: {
          discount: winback.toDiscount(winback.resolveOffer(omega.config)),
          date: stamp(),
        },
      },
    }, { merge: true });

    provider.applyOffer = async (options) => applied.push(options);

    try {
      const { sent, properties } = await acceptOfferReadingProperties(omega, user);

      assert.strictEqual(sent.code, 400, 'Should refuse an offer this subscription already took');
      assert.strictEqual(properties?.additional?.code, 'offer-already-claimed', 'the refusal carries a code the billing card can branch on');
      assert.strictEqual(applied.length, 0, 'and the provider is never asked to discount twice');
    } finally {
      provider.applyOffer = realApplyOffer;
      await firestore.delete(`payments-orders/${orderId}`);
    }
  });

  // ─── the claim on the account ───
  test('records-the-applied-discount-on-the-account', async (t) => {
    const { firestore, omega, config } = await emulator();
    // The order doc is the offer's MEMORY, but the billing card reads the
    // ACCOUNT: the claim lands on both, and the account's copy survives the
    // SAME resolver the client reads it through (which strips unnamed keys).
    const product = paidProduct(t, config);
    if (!product) return;
    const uid = '_test-winback-account';
    const orderId = '_test-winback-account-order';
    const user = subscriber(omega, { uid, product, orderId });
    const provider = providerModule('test');
    const realApplyOffer = provider.applyOffer;
    const applied = [];

    await firestore.set(`users/${uid}`, { owner: uid });
    provider.applyOffer = async (options) => applied.push(options);

    try {
      const { sent } = await acceptOfferReadingProperties(omega, user);

      assert.strictEqual(sent.code, 200, 'Should apply the save offer');
      assert.strictEqual(applied.length, 1, 'and the provider discounted the live subscription once');

      const userDoc = await firestore.get(`users/${uid}`);
      const discount = userDoc?.subscription?.discount;

      assert.strictEqual(discount?.valid, true, 'The account carries the discount that was applied');
      assert.strictEqual(discount.code, sent.body.discount.code, 'the same one the route answered with');
      assert.strictEqual(discount.duration, sent.body.discount.duration, 'for the same duration');
      assert.strictEqual(discount.percent > 0 || discount.unitAmount > 0, true, 'and it is worth something: both shapes are written, so a merge can never leave half of an older discount behind');

      // The source is the whole reason this is safe to read as a CLAIM: a
      // checkout code sets the same node, and a winback pitch suppressed by
      // someone else's promo is an offer silently withheld.
      assert.strictEqual(discount.source, 'winback', 'and it says which system applied it');

      // And WHICH subscription it was applied to: the webhook pipeline compares
      // the incoming subscription against this stamp, so the claim ends with
      // the subscription it was made on and a resubscriber is pitched again.
      assert.strictEqual(discount.resourceId, user.subscription.payment.resourceId, 'stamped with the subscription it discounted');

      // Through the resolver, exactly as the client reads it
      const resolved = new User(userDoc).toJSON().subscription.discount;

      assert.strictEqual(resolved.valid, true, 'The discount survives account resolution');
      assert.strictEqual(resolved.source, 'winback', 'source and all');
      assert.strictEqual(resolved.resourceId, user.subscription.payment.resourceId, 'stamp and all');

      // The claim is still recorded where the refusal reads it
      const orderDoc = await firestore.get(`payments-orders/${orderId}`);
      assert.strictEqual(orderDoc.requests.winback.discount.code, discount.code, 'The order doc keeps the offer memory');

      // A second accept changes NOTHING: it is refused before dispatch, and
      // the account's discount is not doubled, re-stamped or cleared.
      const { sent: second, properties } = await acceptOfferReadingProperties(omega, user);

      assert.strictEqual(second.code, 400, 'Should refuse a second claim');
      assert.strictEqual(properties?.additional?.code, 'offer-already-claimed', 'with the branchable code');
      assert.strictEqual(applied.length, 1, 'the provider is never asked twice');

      const after = (await firestore.get(`users/${uid}`))?.subscription?.discount;

      assert.deepStrictEqual(after, discount, 'and the account carries exactly the one discount it already had');
    } finally {
      provider.applyOffer = realApplyOffer;
      await firestore.delete(`payments-orders/${orderId}`);
      await firestore.delete(`users/${uid}`);
    }
  });

  // ─── a plan in another currency than the brand's ───
  test('a-flat-offer-reaches-only-a-plan-in-the-brands-currency-and-one-in-per-cent-every-plan', async () => {
    // A flat amount is a number of the brand's currency, which is worth something
    // else on a plan that is billed in another one; a share of it is not
    const product = { id: 'premium', name: 'Premium', type: 'subscription', unitAmount: { monthly: 1999 } };
    const flat = { enabled: true, unitAmount: 1000, duration: 'once' };
    const provider = providerModule('test');
    const realApplyOffer = provider.applyOffer;
    const applied = [];

    provider.applyOffer = async ({ discount }) => applied.push(discount.code);

    // One subscriber's answer to the brand's offer, and the discount their account then holds
    const take = async (offer, currency) => {
      const uid = '_test-winback-currency';
      const own = await ownFirestore({ docs: { [`users/${uid}`]: { owner: uid } } });
      const omega = ownOmega({ admin: own.admin, config: { payment: { currency: 'EUR', products: [product], winback: offer } } });
      const user = subscriber(omega, { uid, product, orderId: '_test-winback-currency-order', unitAmount: 1599, currency });

      return { ...(await acceptOfferReadingProperties(omega, user)), held: (await own.read(`users/${uid}`)).subscription?.discount };
    };

    try {
      const refused = await take(flat, 'USD');

      assert.strictEqual(refused.sent.code, 400, `Should refuse a flat offer on a dollar plan, got ${refused.sent.code}`);
      assert.strictEqual(refused.properties?.additional?.code, 'currency-changed', 'with a code the billing card can branch on');
      assert.match(`${refused.sent.body}`, /This offer is not available for a plan billed in USD/);
      assert.deepStrictEqual(applied, [], 'and nothing reached the provider');

      const given = await take(flat, 'EUR');

      assert.strictEqual(given.sent.code, 200, `Should give it on a euro plan, got ${given.sent.code}: ${given.sent.body}`);
      assert.strictEqual(given.sent.body.discount.unitAmount, 1000, 'the page is told what comes off');
      assert.strictEqual(given.held.unitAmount, 1000, 'and the account holds it');

      const inPerCent = await take({ enabled: true, percent: 50, duration: 'once' }, 'USD');

      assert.strictEqual(inPerCent.sent.code, 200, `Should give a share off on any plan, got ${inPerCent.sent.code}: ${inPerCent.sent.body}`);
      assert.deepStrictEqual(applied, ['WINBACK10OFF', 'WINBACK50']);
    } finally {
      provider.applyOffer = realApplyOffer;
    }
  });

  // ─── the provider capability gate ───
  test('declares-which-providers-can-apply-the-offer', async () => {
    // The export IS the declaration. Stripe rides the checkout's coupon
    // plumbing and the test provider mirrors it; PayPal has no discount object
    // and Chargebee no path to a LIVE subscription here, so both export nothing.
    assert.strictEqual(typeof providerModule('stripe').applyOffer, 'function', 'Stripe applies the offer');
    assert.strictEqual(typeof providerModule('test').applyOffer, 'function', 'the test provider applies the offer');
    assert.strictEqual(typeof providerModule('paypal').applyOffer, 'undefined', 'PayPal declares it cannot');
    assert.strictEqual(typeof providerModule('chargebee').applyOffer, 'undefined', 'Chargebee declares it cannot');
  });

  test('refuses-a-provider-that-cannot-discount-with-a-branchable-code', async (t) => {
    const { omega, config } = await emulator();
    const product = paidProduct(t, config);
    if (!product) return;

    for (const provider of ['paypal', 'chargebee']) {
      const user = subscriber(omega, { uid: `_test-winback-${provider}`, product, provider, resourceId: `sub_${provider}_winback` });
      const { sent, properties } = await acceptOfferReadingProperties(omega, user);

      assert.strictEqual(sent.code, 400, `${provider}: Should refuse before dispatch`);
      assert.strictEqual(properties?.additional?.code, 'not-supported-by-provider', `${provider}: the refusal carries the code the billing card branches on`);
    }
  });

  // ─── the happy path, over the wire ───
  test('applies-the-offer-and-claims-it-once', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['route-winback-success'].uid;
    const product = paidProduct(t, config);
    if (!product) return;

    // Step 1: a real paid subscription on the test provider
    const intentResponse = await http.as('route-winback-success').post('omega/payments/intent', {
      provider: 'test',
      productId: product.id,
      frequency: 'monthly',
    });

    assertSuccess(intentResponse, 'Intent should succeed');

    // Step 2: the auto-webhook activates it
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${uid}`);
      assert.ok(userDoc?.subscription?.payment?.provider === 'test'
        && userDoc?.subscription?.payment?.resourceId
        && userDoc?.subscription?.status === 'active');
    }, { timeout: 15000, interval: 500 });

    // Step 3: the customer starts cancelling and takes the offer instead
    const response = await http.as('route-winback-success').post('omega/payments/winback', {
      confirmed: true,
    });

    assertSuccess(response, 'Should apply the save offer');
    assert.strictEqual(response.data.success, true, 'Should return success: true');
    assert.strictEqual(response.data.discount.valid, true, 'Should answer with the discount it applied');

    // Step 4: the subscription is UNCHANGED: the cancel never happened and
    // a coupon does not move the plan, the cadence or the renewal
    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc.subscription.status, 'active', 'The subscription is still active');
    assert.strictEqual(userDoc.subscription.cancellation?.pending, false, 'and nothing is scheduled to cancel');

    // Step 5: the claim is on the order doc: the offer's whole memory
    const orderId = userDoc.subscription.payment.orderId;
    const orderDoc = await firestore.get(`payments-orders/${orderId}`);

    assert.strictEqual(orderDoc.requests.winback.discount.code, response.data.discount.code, 'The claim records the discount applied');
    assert.ok(orderDoc.requests.winback.date.timestampUNIX > 0, 'and when it was claimed');

    // …and on the ACCOUNT, which is what the billing card reads
    assert.strictEqual(userDoc.subscription.discount.code, response.data.discount.code, 'The account carries the applied discount');
    assert.strictEqual(userDoc.subscription.discount.source, 'winback', 'stamped with the system that applied it');

    // Step 6: it is claimed ONCE: an offer takeable on every cancel dialog
    // is a permanent discount nobody agreed to
    const second = await http.as('route-winback-success').post('omega/payments/winback', {
      confirmed: true,
    });

    assertError(second, 400, 'Should refuse a second claim on the same subscription');
  });
});
