/**
 * Test: POST /payments/intent
 * Tests intent creation endpoint validation + end-to-end flow via test provider
 *
 * Validation tests use provider=stripe (fail at SDK step, proving validation logic)
 * Success tests use provider=test (full intent→webhook→trigger pipeline)
 *
 * Product-agnostic: resolves the first paid product from config.payment.products.
 * If the brand has no paid product configured, each test skips: this is a
 * config-gap, not a code failure.
 */
const { buildUser, callHandler } = require('../../../lib/_route-harness.js');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const intentHandler = loadHandler(require.resolve('../../../../dist/omega/routes/payments/intent/post.js'));
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { stagedOmegaWith } = require('../../../lib/_staged-omega.js');

// Why a stand-in: no input makes the webhook pipeline write the intent between two
// of the route's own writes, and that instant is what the race case is about. So the
// route's intent write alone is held, on a real instance, until the pipeline has
// written; nothing else is faked.

/**
 * A stand-in that answers every key off the real object, functions bound to it,
 * except the ones `overrides` names
 * @param {object} real - The object to forward to
 * @param {object} overrides - The keys answered here instead
 * @returns {object} The forwarding stand-in
 */
function forward(real, overrides) {
  return new Proxy({}, {
    get(_, key) {
      if (Object.hasOwn(overrides, key)) {
        return overrides[key];
      }

      const value = Reflect.get(real, key, real);
      return typeof value === 'function' ? value.bind(real) : value;
    },
  });
}

/**
 * The run's Omega with the webhook made to win the race against the route: every
 * `payments-intents` write the route makes AFTER the test provider fires its
 * webhook is held until the pipeline has settled that order. The provider reads
 * the webhook URL off `getApiUrl()` the moment it fires, which is the signal.
 * @param {object} t - The case
 * @param {object} omega - The run's Omega
 * @param {object} firestore - The run's Firestore helper
 * @returns {object} The Omega to hand the route
 */
function webhookFirstOmega(t, omega, firestore) {
  const admin = omega.firebase.admin;
  let webhookFired = false;

  const pipelineSettled = (orderId) => t.waitFor(async () => {
    assert.ok(await firestore.exists(`payments-orders/${orderId}`), 'the pipeline writes the order');
    const intent = await firestore.get(`payments-intents/${orderId}`);
    assert.strictEqual(intent?.status, 'completed', 'the pipeline completes the intent');
  }, { timeout: SPAWN_TIMEOUT, interval: 250 });

  const heldWrite = (ref, method) => async (...args) => {
    if (webhookFired) {
      await pipelineSettled(ref.id);
    }

    return ref[method](...args);
  };

  const doc = (docPath) => {
    const ref = admin.firestore().doc(docPath);

    return docPath.startsWith('payments-intents/')
      ? forward(ref, { set: heldWrite(ref, 'set'), update: heldWrite(ref, 'update') })
      : ref;
  };

  return forward(omega, {
    getApiUrl: (...args) => {
      webhookFired = true;
      return omega.getApiUrl(...args);
    },
    firebase: forward(omega.firebase, {
      admin: forward(admin, {
        firestore: () => forward(admin.firestore(), { doc }),
      }),
    }),
  });
}

/**
 * Wait for the webhook the test provider fires for a checkout to settle: the
 * pipeline it starts is the checkout's last step, and settles the webhook once
 * its user, order and intent writes are done.
 * @param {object} t - The case
 * @param {object} firestore - The run's Firestore helper
 * @param {string} sessionId - The checkout session the intent route answered
 * @returns {Promise<object>} The settled webhook doc
 */
function autoWebhookSettled(t, firestore, sessionId) {
  return t.waitFor(async () => {
    const webhook = await firestore.get(`payments-webhooks/${sessionId.replace('_test-cs-', '_test-evt-')}`);
    assert.ok(['completed', 'failed'].includes(webhook?.status), `the auto-webhook settles, got ${webhook?.status}`);
    return webhook;
  }, { timeout: SPAWN_TIMEOUT, interval: 500 });
}

/**
 * A real Omega of the case's own that sells `product` with no price on it, so
 * the test provider throws once the route has written the intent. The catalog
 * is the only change to the run's staged project.
 * @param {object} config - The run's config (`projectDir` read)
 * @param {object} product - The one-time product to strip of its price
 * @returns {object} The instance
 */
function unpricedOmega(config, product) {
  return stagedOmegaWith(config, (staged) => {
    staged.payment.products = staged.payment.products.map((p) => (p.id === product.id ? { ...p, unitAmount: {} } : p));
  });
}

/**
 * `omega` with `afterIntentWrite` run on each `payments-intents` doc the route
 * writes, once its write has landed and before the route goes on.
 * @param {object} omega - The instance to hand the route
 * @param {Function} afterIntentWrite - Called with the intent's ref
 * @returns {object} The Omega to hand the route
 */
function afterIntentWrites(omega, afterIntentWrite) {
  const admin = omega.firebase.admin;

  const doc = (docPath) => {
    const ref = admin.firestore().doc(docPath);

    return docPath.startsWith('payments-intents/')
      ? forward(ref, {
        set: async (...args) => {
          const result = await ref.set(...args);
          await afterIntentWrite(ref);
          return result;
        },
      })
      : ref;
  };

  return forward(omega, {
    firebase: forward(omega.firebase, {
      admin: forward(admin, {
        firestore: () => forward(admin.firestore(), { doc }),
      }),
    }),
  });
}

/**
 * The ids of every `payments-intents` doc `uid` owns.
 * @param {object} admin - The run's firebase-admin
 * @param {string} uid - The owner
 * @returns {Promise<string[]>}
 */
async function intentIdsOf(admin, uid) {
  const snapshot = await admin.firestore().collection('payments-intents').where('owner', '==', uid).get();
  return snapshot.docs.map((doc) => doc.id);
}

/**
 * The intent route's data for a one-time checkout of `product` on the test provider.
 * @param {object} product - The product
 * @returns {object}
 */
const oneTimeCheckout = (product) => ({
  provider: 'test',
  productId: product.id,
  frequency: null,
  trial: false,
  verification: {},
  attribution: null,
  trackingConsent: null,
  discount: null,
  supplemental: {},
  simulate: null,
});

describe('Payment intent creation', () => {
  test('rejects-unauthenticated', async (t) => {
    const { http, config } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    const response = await http.post('omega/payments/intent', {
      provider: 'stripe',
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertError(response, 401, 'Should reject unauthenticated request');
  });

  test('rejects-missing-provider', async (t) => {
    const { http, config } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    const response = await http.as('basic').post('omega/payments/intent', {
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertError(response, 400, 'Should reject missing provider');
  });

  test('rejects-missing-product-id', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/intent', {
      provider: 'stripe',
      frequency: 'monthly',
    });

    assertError(response, 400, 'Should reject missing productId');
  });

  test('rejects-missing-frequency-for-subscription', async (t) => {
    const { http, config } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.type === 'subscription' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid subscription product configured in this brand');
    }

    const response = await http.as('basic').post('omega/payments/intent', {
      provider: 'stripe',
      productId: paidProduct.id,
    });

    assertError(response, 400, 'Should reject missing frequency for subscription product');
  });

  test('rejects-active-paid-user', async (t) => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('premium-active');
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    const response = await http.post('omega/payments/intent', {
      provider: 'stripe',
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertError(response, 400, 'Should reject user with active subscription');
  });

  test('rejects-suspended-user', async (t) => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('premium-suspended');
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    const response = await http.post('omega/payments/intent', {
      provider: 'stripe',
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertError(response, 400, 'Should reject user with suspended subscription');
  });

  test('rejects-cancelling-user', async (t) => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('premium-cancelling');
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    const response = await http.post('omega/payments/intent', {
      provider: 'stripe',
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertError(response, 400, 'Should reject user with cancelling subscription');
  });

  test('allows-cancelled-user', async (t) => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('premium-expired');
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    const response = await http.post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertSuccess(response, 'Should allow user with fully cancelled subscription');
  });

  test('rejects-invalid-product', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/payments/intent', {
      provider: 'stripe',
      productId: 'nonexistent-product',
      frequency: 'monthly',
    });

    assertError(response, 400, 'Should reject invalid product');
  });

  test('rejects-unknown-simulate-value', async (t) => {
    const { http, config } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    const response = await http.as('basic').post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: 'monthly',
      simulate: 'explode',
    });

    assertError(response, 400, 'simulate should be allow-listed');
  });

  test('rejects-unknown-provider', async (t) => {
    const { http, config } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    const response = await http.as('basic').post('omega/payments/intent', {
      provider: 'unknown-provider',
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertError(response, 400, 'Should reject unknown provider');
  });

  test('rejects-a-product-type-the-provider-does-not-sell', async (t) => {
    const { http, config } = await emulator();
    // The provider gate reads the registry: Coinbase Commerce's row sells
    // no subscription, so the route refuses before any provider module runs
    const plan = config.payment.products.find(p => p.id !== 'basic' && p.type === 'subscription' && p.unitAmount);
    if (!plan) {
      return t.skip('No paid subscription configured in this brand');
    }

    const response = await http.as('basic').post('omega/payments/intent', {
      provider: 'coinbase',
      productId: plan.id,
      frequency: 'monthly',
    });

    assertError(response, 400, 'Should refuse a subscription on a provider that sells none');
    assert.match(`${response.error}`, /Coinbase Commerce cannot sell a subscription/, 'The refusal names the provider and the product type');
  });

  test('rejects-invalid-discount-code', async (t) => {
    const { http, config } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    const response = await http.as('basic').post('omega/payments/intent', {
      provider: 'stripe',
      productId: paidProduct.id,
      frequency: 'monthly',
      discount: 'FAKECODE',
    });

    assertError(response, 400, 'Should reject invalid discount code');
  });

  test('saves-discount-to-intent-doc', async (t) => {
    const { http, firestore, config } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }
    const frequency = Object.keys(paidProduct.unitAmount)[0];

    const response = await http.as('intent-discount-validation').post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency,
      discount: 'FLASH20',
    });

    assertSuccess(response, 'Should succeed with valid discount');

    // Verify discount was resolved and saved to intent doc
    const intentDoc = await firestore.get(`payments-intents/${response.data.orderId}`);
    assert.ok(intentDoc.discount, 'Discount should be saved on intent');
    assert.strictEqual(intentDoc.discount.code, 'FLASH20', 'Discount code should match');
    assert.strictEqual(intentDoc.discount.percent, 20, 'Discount percent should be 20');
    assert.strictEqual(intentDoc.discount.duration, 'once', 'Discount duration should be once');

    const webhook = await autoWebhookSettled(t, firestore, response.data.id);
    assert.strictEqual(webhook.status, 'completed', `The discounted checkout completes: ${webhook.error}`);
  });

  // The client's checkout context (first/last touch, tracking consent) rides
  // UNTOUCHED onto the intent, then the order. The requester's IP and user agent,
  // what Meta and TikTok match a server conversion on, are captured here: the
  // completing webhook comes from the provider, not the customer's browser.
  test('saves-attribution-tracking-consent-and-supplemental-to-intent-doc', async (t) => {
    const { http, firestore, config } = await emulator();
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }
    const frequency = Object.keys(paidProduct.unitAmount)[0];

    const attribution = {
      first: {
        tags: { utm_source: 'newsletter', utm_medium: 'email' },
        referrer: 'https://news.ycombinator.com/',
        url: 'https://brand.test/',
        page: '/',
        timestamp: '2025-06-01T00:00:00.000Z',
      },
      last: {
        tags: { utm_source: 'meta', utm_campaign: 'launch' },
        clickIds: { fbclid: 'FB1', gclid: 'G1' },
        referrer: 'https://facebook.com/',
        url: 'https://brand.test/pricing?utm_source=meta',
        page: '/pricing',
        timestamp: '2025-08-01T00:00:00.000Z',
      },
      affiliate: { code: 'IAN7', timestamp: '2025-08-01T00:00:00.000Z', url: 'https://brand.test/', page: '/' },
      // The platform cookies the checkout reads off document.cookie at send
      // time: just another key on a passthrough field, so proving the
      // whole object survives proves these do.
      cookies: { fbc: 'fb.1.1754006400000.FB1', fbp: 'fb.1.1754006400000.987654321', ttp: 'TTP1' },
    };
    // The snapshot the web consent module writes under storage.trackingConsent.
    const trackingConsent = {
      analytics: true,
      marketing: false,
      region: 'opt-in',
      timestamp: '2026-08-01T00:00:00.000Z',
      version: 1,
    };

    const response = await http.as('journey-payments-intent-attribution').post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency,
      attribution,
      trackingConsent,
      supplemental: { referral: 'friend' },
    });

    assertSuccess(response, 'Should succeed with attribution, trackingConsent and supplemental');

    const intentDoc = await firestore.get(`payments-intents/${response.data.orderId}`);
    assert.deepStrictEqual(intentDoc.attribution, attribution, 'Attribution should be stored verbatim on the intent');
    assert.deepStrictEqual(intentDoc.trackingConsent, trackingConsent, 'Tracking consent should be stored verbatim on the intent');
    assert.strictEqual(intentDoc.supplemental.referral, 'friend', 'Supplemental should be saved');
    assert.strictEqual(typeof intentDoc.request, 'object', 'The requester context should be captured on the intent');
    assert.strictEqual(Object.hasOwn(intentDoc.request, 'ip'), true, 'The client IP slot is always written: null when no header carries one');
    assert.strictEqual(Object.hasOwn(intentDoc.request, 'userAgent'), true, 'The user agent slot is always written');

    // The auto-webhook folds the intent's checkout context onto the order.
    const webhook = await autoWebhookSettled(t, firestore, response.data.id);
    assert.strictEqual(webhook.status, 'completed', `The checkout completes: ${webhook.error}`);

    const orderDoc = await firestore.get(`payments-orders/${response.data.orderId}`);
    assert.deepStrictEqual(orderDoc.attribution, attribution, 'The order fold copies attribution unchanged');
    assert.deepStrictEqual(orderDoc.trackingConsent, trackingConsent, 'The order fold copies trackingConsent unchanged');
    assert.deepStrictEqual(orderDoc.request, intentDoc.request, 'The order fold copies the captured request context: the conversion match data reads it from the order');
  });

  test('succeeds-with-test-provider', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['journey-payments-intent'].uid;
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }

    const response = await http.as('journey-payments-intent').post('omega/payments/intent', {
      provider: 'test',
      productId: paidProduct.id,
      frequency: 'monthly',
    });

    assertSuccess(response, 'Should succeed with test provider');
    assert.ok(response.data.id, 'Should return intent ID');
    assert.ok(response.data.orderId, 'Should return orderId');
    assert.match(response.data.orderId, /^\d{4}-\d{4}-\d{4}$/, 'orderId should be XXXX-XXXX-XXXX format');
    assert.ok(response.data.url, 'Should return URL');

    // Verify intent doc was saved (keyed by orderId)
    const intentDoc = await firestore.get(`payments-intents/${response.data.orderId}`);
    assert.ok(intentDoc, 'Intent doc should exist');
    assert.strictEqual(intentDoc.intentId, response.data.id, 'Intent ID should match response');
    assert.strictEqual(intentDoc.provider, 'test', 'Provider should be test');
    assert.strictEqual(intentDoc.productId, paidProduct.id, 'Product should match');

    // The auto-webhook activates the subscription
    const webhook = await autoWebhookSettled(t, firestore, response.data.id);
    assert.strictEqual(webhook.status, 'completed', `The checkout completes: ${webhook.error}`);

    const userDoc = await firestore.get(`users/${uid}`);
    assert.strictEqual(userDoc.subscription.product.id, paidProduct.id, 'The subscription is on the bought product');
  });

  test('downgrades-trial-for-user-with-history', async (t) => {
    const { http, accounts, firestore, config } = await emulator();
    const uid = accounts['journey-payments-intent-trial'].uid;
    const paidProduct = config.payment.products.find(p => p.id !== 'basic' && p.unitAmount);
    if (!paidProduct) {
      return t.skip('No paid product configured in this brand');
    }
    const orderDocPath = `payments-orders/_test-order-history-${uid}`;

    // Create fake subscription history so user is ineligible for trial
    await firestore.set(orderDocPath, { owner: uid, type: 'subscription', provider: 'test', status: 'cancelled' });

    try {
      const response = await http.as('journey-payments-intent-trial').post('omega/payments/intent', {
        provider: 'test',
        productId: paidProduct.id,
        frequency: 'monthly',
        trial: true,
      });

      // Should succeed (not reject with 400): trial silently downgraded
      assertSuccess(response, 'Should not reject: trial silently downgraded');

      // Verify intent saved with trial=false (keyed by orderId)
      const intentDoc = await firestore.get(`payments-intents/${response.data.orderId}`);
      assert.strictEqual(intentDoc.trial, false, 'Trial should be false (downgraded)');

      // The auto-webhook activates the subscription
      const webhook = await autoWebhookSettled(t, firestore, response.data.id);
      assert.strictEqual(webhook.status, 'completed', `The checkout completes: ${webhook.error}`);

      const userDoc = await firestore.get(`users/${uid}`);
      assert.strictEqual(userDoc.subscription.product.id, paidProduct.id, 'The subscription is on the bought product');
    } finally {
      await firestore.delete(orderDocPath);
    }
  });

  // A provider's webhook can land before the route has written the intent: the
  // pipeline must still find the full checkout context, and the route must not
  // write `pending` back over the `completed` the pipeline stamped.
  test('a-webhook-that-beats-the-route-still-finds-the-intent', async (t) => {
    const { accounts, firestore, omega, config } = await emulator();
    const product = config.payment.products.find(p => p.type === 'one-time' && p.unitAmount?.once);
    if (!product) {
      return t.skip('No one-time product configured in this brand');
    }

    const userDoc = await firestore.get(`users/${accounts['journey-payments-intent-attribution'].uid}`);
    const attribution = { last: { tags: { utm_source: 'race' }, page: '/pricing' } };

    const sent = await callHandler({
      omega: webhookFirstOmega(t, omega, firestore),
      handler: intentHandler,
      functionName: 'payments-intent',
      user: buildUser(userDoc),
      data: {
        provider: 'test',
        productId: product.id,
        frequency: null,
        trial: false,
        verification: {},
        attribution,
        trackingConsent: null,
        discount: 'FLASH20',
        supplemental: {},
        simulate: null,
      },
    });

    assert.strictEqual(sent.code, 200, `The checkout answers 200, got ${sent.code}: ${JSON.stringify(sent.body)}`);

    const order = await firestore.get(`payments-orders/${sent.body.orderId}`);
    assert.deepStrictEqual(order.attribution, attribution, 'The pipeline folds the checkout attribution onto the order');
    assert.strictEqual(order.discount?.code, 'FLASH20', 'The pipeline folds the checkout discount onto the order');

    const intent = await firestore.get(`payments-intents/${sent.body.orderId}`);
    assert.strictEqual(intent.status, 'completed', 'The route never writes pending over the status the pipeline wrote');
    assert.strictEqual(intent.intentId, sent.body.id, 'The provider session id still lands on the intent');
  });

  // PayPal and Coinbase answer with the code off already, so the list price and its
  // currency have to stand on the intent before either is asked for anything
  test('the-intent-holds-the-list-price-and-its-currency-before-the-provider-is-called', async (t) => {
    const { accounts, firestore, config } = await emulator();
    const product = config.payment.products.find(p => p.type === 'one-time' && p.unitAmount?.once);
    if (!product) {
      return t.skip('No one-time product configured in this brand');
    }

    const userDoc = await firestore.get(`users/${accounts['journey-payments-intent-attribution'].uid}`);
    const inEuros = stagedOmegaWith(config, (staged) => {
      staged.payment.currency = 'EUR';
      staged.payment.products = staged.payment.products.map((p) => (p.id === product.id ? { ...p, unitAmount: { once: 4999 } } : p));
    });
    const seen = [];

    const sent = await callHandler({
      omega: afterIntentWrites(inEuros, async (ref) => seen.push((await ref.get()).data())),
      handler: intentHandler,
      functionName: 'payments-intent',
      user: buildUser(userDoc),
      data: { ...oneTimeCheckout(product), discount: 'FLASH20', simulate: 'abandon' },
    });

    assert.strictEqual(sent.code, 200, `The checkout answers 200, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(seen.length, 1, 'The route wrote the intent before it called the provider');
    assert.strictEqual(seen[0].unitAmount, 4999, 'The list price, the code beside it and not off it');
    assert.strictEqual(seen[0].discount.percent, 20);
    assert.strictEqual(seen[0].currency, 'EUR', 'In the brand\'s currency');
  });

  test('a-provider-call-that-throws-deletes-the-intent-it-left', async (t) => {
    const { accounts, firestore, admin, config } = await emulator();
    const product = config.payment.products.find(p => p.type === 'one-time' && p.unitAmount?.once);
    if (!product) {
      return t.skip('No one-time product configured in this brand');
    }

    const uid = accounts['journey-payments-intent-attribution'].uid;
    const userDoc = await firestore.get(`users/${uid}`);
    const before = await intentIdsOf(admin, uid);

    const sent = await callHandler({
      omega: unpricedOmega(config, product),
      handler: intentHandler,
      functionName: 'payments-intent',
      user: buildUser(userDoc),
      data: oneTimeCheckout(product),
    });

    assert.strictEqual(sent.code, 500, `The failed provider call answers 500, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.deepStrictEqual(await intentIdsOf(admin, uid), before, 'No intent is left with no checkout behind it');
  });

  test('a-provider-call-that-throws-keeps-an-intent-the-pipeline-wrote-since', async (t) => {
    const { accounts, firestore, config } = await emulator();
    const product = config.payment.products.find(p => p.type === 'one-time' && p.unitAmount?.once);
    if (!product) {
      return t.skip('No one-time product configured in this brand');
    }

    const userDoc = await firestore.get(`users/${accounts['journey-payments-intent-attribution'].uid}`);
    const written = [];
    // A later write to the intent, as the webhook pipeline's would be, landing before the provider throws
    const pipelineWrite = async (ref) => {
      written.push(ref.path);
      await ref.update({ status: 'completed' });
    };

    const sent = await callHandler({
      omega: afterIntentWrites(unpricedOmega(config, product), pipelineWrite),
      handler: intentHandler,
      functionName: 'payments-intent',
      user: buildUser(userDoc),
      data: oneTimeCheckout(product),
    });

    assert.strictEqual(sent.code, 500, `The failed provider call answers 500, got ${sent.code}: ${JSON.stringify(sent.body)}`);
    assert.strictEqual(written.length, 1, 'The route wrote the intent before it called the provider');
    const intent = await firestore.get(written[0]);
    assert.strictEqual(intent?.status, 'completed', 'The intent the pipeline wrote since stands');
  });
});
