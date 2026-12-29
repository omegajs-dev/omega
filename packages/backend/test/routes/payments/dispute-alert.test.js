/**
 * Test: POST /payments/dispute-alert
 * Tests the dispute alert endpoint validates requests and saves to Firestore
 *
 * The run's brand sells in dollars, so a case about another currency calls the real
 * route on an instance of its own, over a Firestore of its own.
 */

const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const handler = loadHandler(require.resolve('../../../dist/omega/routes/payments/dispute-alert/post.js'));
const { callHandler } = require('../../lib/_route-harness.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega } = require('../../lib/_own-omega.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');

/**
 * Send an alert to a brand that sells in euros
 * @param {object} sent - What the alert says beside its id, its card and its date
 * @returns {Promise<{ unitAmount: number, currency: string }>} The sum the saved alert holds
 */
async function alertAtEuroBrand(sent) {
  const own = await ownFirestore();
  const id = '_test-dispute-euro-brand';
  const { code, body } = await callHandler({
    omega: ownOmega({ admin: own.admin, config: { payment: { currency: 'EUR', products: [] } } }),
    handler,
    functionName: 'payments-dispute-alert',
    req: { query: { key: process.env.OMEGA_WEBHOOK_KEY }, body: { id, card: '4242', transactionDate: '2026-03-07', ...sent } },
  });

  assert.strictEqual(code, 200, `${JSON.stringify(sent)} should be accepted: ${JSON.stringify(body)}`);
  const { unitAmount, currency } = (await own.read(`payments-disputes/${id}`)).alert;

  return { unitAmount, currency };
}

describe('Dispute alert endpoint', () => {
  test('rejects-missing-key', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/dispute-alert', {});

    assertError(response, 401, 'Should reject missing key');
  });

  test('rejects-invalid-key', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post('omega/payments/dispute-alert?key=wrong-key', {});

    assertError(response, 401, 'Should reject invalid key');
  });

  test('rejects-unknown-provider', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post(`omega/payments/dispute-alert?provider=unknown&key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: '_test-dispute-unknown-provider',
      card: '4242',
      amount: 9.99,
      transactionDate: '2026-01-15',
    });

    assertError(response, 400, 'Should reject unknown alert provider');
  });

  test('rejects-missing-id', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      card: '4242',
      amount: 9.99,
      transactionDate: '2026-01-15',
    });

    assertError(response, 400, 'Should reject missing id');
  });

  test('rejects-missing-card', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: '_test-dispute-no-card',
      amount: 9.99,
      transactionDate: '2026-01-15',
    });

    assertError(response, 400, 'Should reject missing card');
  });

  test('rejects-missing-amount', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: '_test-dispute-no-amount',
      card: '4242',
      transactionDate: '2026-01-15',
    });

    assertError(response, 400, 'Should reject missing amount');
  });

  test('rejects-missing-transaction-date', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: '_test-dispute-no-date',
      card: '4242',
      amount: 9.99,
    });

    assertError(response, 400, 'Should reject missing transactionDate');
  });

  test('saves-the-currency-an-alert-names', async () => {
    const { http, firestore } = await emulator();
    const alertId = '_test-dispute-euros';

    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: alertId,
      card: '4242',
      amount: '500.00',
      currency: 'eur',
      transactionDate: '2026-03-07',
    });

    assertSuccess(response, 'Should accept an alert in euros');

    const doc = await firestore.get(`payments-disputes/${alertId}`);
    assert.strictEqual(doc.alert.unitAmount, 50000, 'The amount in the smallest unit');
    assert.strictEqual(doc.alert.currency, 'EUR', 'In the alert\'s own currency, in capital letters');
  });

  test('an-alert-with-no-currency-takes-the-brands', async () => {
    assert.deepStrictEqual(await alertAtEuroBrand({ amount: 29.99 }), { unitAmount: 2999, currency: 'EUR' });
  });

  test('an-alert-whose-currency-is-no-code-counts-as-one-with-none', async () => {
    // An alert refused for how it writes its currency is a dispute the brand never hears of
    for (const [written, currency] of [['$', 'EUR'], ['US Dollar', 'EUR'], ['usd ', 'USD']]) {
      assert.deepStrictEqual(await alertAtEuroBrand({ amount: 29.99, currency: written }), { unitAmount: 2999, currency }, `"${written}"`);
    }
  });

  test('takes-an-amount-with-more-digits-than-its-currency-has', async () => {
    const { http, firestore } = await emulator();
    // Chargeblast sends a floating number, and an alert refused for its last
    // digits is a dispute the brand never hears of
    const alerts = [
      { name: 'usd', amount: 128.44000001, currency: 'usd', unitAmount: 12844 },
      { name: 'jpy', amount: 1000.4, currency: 'jpy', unitAmount: 1000 },
    ];

    for (const { name, amount, currency, unitAmount } of alerts) {
      const id = `_test-dispute-digits-${name}`;
      const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, { id, card: '4242', amount, currency, transactionDate: '2026-03-07' });

      assertSuccess(response, `Should accept ${amount} ${currency}`);
      assert.strictEqual((await firestore.get(`payments-disputes/${id}`)).alert.unitAmount, unitAmount, `${amount} ${currency} in the smallest unit`);
    }
  });

  test('rejects-an-amount-that-is-no-number', async () => {
    const { http } = await emulator();
    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: '_test-dispute-no-number',
      card: '4242',
      amount: 'a lot',
      transactionDate: '2026-03-07',
    });

    assertError(response, 400, 'Should reject an amount that is no number');
  });

  test('accepts-valid-chargeblast-alert', async (t) => {
    const { http, firestore } = await emulator();
    const alertId = '_test-dispute-valid';

    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: alertId,
      card: '4242424242424242',
      cardBrand: 'Visa',
      amount: 29.99,
      transactionDate: '2026-03-07 14:30:00',
      // Chargeblast's own field name on the wire; the route normalizes it
      // onto `alert.provider`
      processor: 'stripe',
      alertType: 'FRAUD',
      customerEmail: 'test@example.com',
      externalOrder: 'ch_test123',
      metadata: 'pi_test456',
      externalUrl: 'https://dashboard.stripe.com/charges/ch_test123',
      reasonCode: 'WIP',
      subprovider: 'Ethoca',
      isRefunded: false,
    });

    assertSuccess(response, 'Should accept valid Chargeblast alert');
    assert.strictEqual(response.data.received, true, 'Should confirm receipt');

    // The on-write trigger takes only a `pending` dispute and always ends it, so
    // its end status proves the route saved the alert as pending; reading the
    // status before it ends would race the trigger.
    const doc = await t.waitFor(async () => {
      const saved = await firestore.get(`payments-disputes/${alertId}`);
      assert.ok(saved, 'Dispute doc should exist in Firestore');
      assert.ok(['resolved', 'no-match', 'failed'].includes(saved.status), `The trigger should end the saved alert, got status ${saved.status}`);
      return saved;
    }, { timeout: 30000, interval: 250 });
    assert.strictEqual(doc.provider, 'chargeblast', 'Provider should be chargeblast');

    // Verify core normalized alert data
    assert.strictEqual(doc.alert.card.last4, '4242', 'Should extract last4 from full card number');
    assert.strictEqual(doc.alert.card.brand, 'visa', 'Should lowercase card brand');
    assert.strictEqual(doc.alert.unitAmount, 2999, 'The decimal of the alert should be saved as a whole number');
    assert.strictEqual(doc.alert.transactionDate, '2026-03-07', 'Should extract date without time');
    assert.strictEqual(doc.alert.provider, 'stripe', 'Provider should be stripe');

    // Verify new normalized fields
    assert.strictEqual(doc.alert.alertType, 'FRAUD', 'Alert type should be preserved');
    assert.strictEqual(doc.alert.customerEmail, 'test@example.com', 'Customer email should be preserved');
    assert.strictEqual(doc.alert.chargeId, 'ch_test123', 'Charge ID should be extracted from externalOrder');
    assert.strictEqual(doc.alert.paymentIntentId, 'pi_test456', 'Payment intent ID should be extracted from metadata');
    assert.strictEqual(doc.alert.stripeUrl, 'https://dashboard.stripe.com/charges/ch_test123', 'Stripe URL should be preserved');
    assert.strictEqual(doc.alert.reasonCode, 'WIP', 'Reason code should be preserved');
    assert.strictEqual(doc.alert.subprovider, 'Ethoca', 'Subprovider should be preserved');
    assert.strictEqual(doc.alert.isRefunded, false, 'isRefunded should be preserved');

    // Verify raw payload is preserved
    assert.ok(doc.raw, 'Raw payload should be preserved');
    assert.strictEqual(doc.raw.id, alertId, 'Raw id should match');
  });

  test('accepts-alert-with-alertId-field', async () => {
    const { http, firestore } = await emulator();
    const alertId = '_test-dispute-alertid-field';

    // Chargeblast alert.created events use alertId instead of id
    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      alertId: alertId,
      card: '546616******5805',
      cardBrand: 'Mastercard',
      amount: 8,
      transactionDate: '2026-03-19 00:00:00.000000Z',
    });

    assertSuccess(response, 'Should accept alert using alertId field');

    const doc = await firestore.get(`payments-disputes/${alertId}`);
    assert.ok(doc, 'Dispute doc should exist in Firestore');
    assert.strictEqual(doc.id, alertId, 'Doc ID should match alertId');
    assert.strictEqual(doc.alert.id, alertId, 'Alert id should be set from alertId');
    assert.strictEqual(doc.alert.card.last4, '5805', 'Should extract last4 from masked card');
  });

  test('accepts-alert-without-optional-fields', async () => {
    const { http, firestore } = await emulator();
    const alertId = '_test-dispute-minimal';

    // Send minimal alert (alert.created shape: no externalOrder, metadata, etc.)
    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: alertId,
      card: '9124',
      amount: 10,
      transactionDate: '2026-03-21 00:01:02',
    });

    assertSuccess(response, 'Should accept minimal alert');

    const doc = await firestore.get(`payments-disputes/${alertId}`);
    assert.strictEqual(doc.alert.card.last4, '9124', 'Should use card as last4');
    assert.strictEqual(doc.alert.provider, 'stripe', 'Provider should default to stripe');
    assert.strictEqual(doc.alert.chargeId, null, 'Charge ID should be null when not provided');
    assert.strictEqual(doc.alert.paymentIntentId, null, 'Payment intent should be null when not provided');
    assert.strictEqual(doc.alert.customerEmail, null, 'Customer email should be null when not provided');
    assert.strictEqual(doc.alert.alertType, null, 'Alert type should be null when not provided');
    assert.strictEqual(doc.alert.stripeUrl, null, 'Stripe URL should be null when not provided');
    assert.strictEqual(doc.alert.reasonCode, null, 'Reason code should be null when not provided');
    assert.strictEqual(doc.alert.subprovider, null, 'Subprovider should be null when not provided');
    assert.strictEqual(doc.alert.isRefunded, false, 'isRefunded should default to false');
  });

  test('accepts-alert-with-last4-only', async () => {
    const { http, firestore } = await emulator();
    const alertId = '_test-dispute-last4';

    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: alertId,
      card: '1234',
      amount: 9.99,
      transactionDate: '2026-01-15',
    });

    assertSuccess(response, 'Should accept alert with card last4 only');

    const doc = await firestore.get(`payments-disputes/${alertId}`);
    assert.strictEqual(doc.alert.card.last4, '1234', 'Should use card value as last4 when already 4 digits');
    assert.strictEqual(doc.alert.provider, 'stripe', 'Provider should default to stripe');
  });

  test('deduplicates-dispute-alerts', async () => {
    const { http, firestore } = await emulator();
    const alertId = '_test-dispute-duplicate';

    // Seed an in-flight 'processing' dispute rather than POST a first alert: the route's
    // async on-write trigger can move a synthetic doc with no matching charge to 'failed',
    // which the dedup contract treats as RETRYABLE, not a duplicate. Seeding is the
    // deterministic way onto the dedup path.
    await firestore.set(`payments-disputes/${alertId}`, {
      id: alertId,
      owner: null,
      status: 'processing',
    });

    // A subsequent identical alert must be reported as a duplicate (not reprocessed).
    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: alertId,
      card: '4242',
      amount: 29.99,
      transactionDate: '2026-03-07',
    });

    assertSuccess(response, 'Duplicate should still return 200');
    assert.strictEqual(response.data.duplicate, true, 'Should indicate duplicate');
  });

  test('retries-failed-alerts', async () => {
    const { http, firestore } = await emulator();
    const alertId = '_test-dispute-retry';

    // Pre-seed a failed dispute
    await firestore.set(`payments-disputes/${alertId}`, {
      id: alertId,
      owner: null,
      status: 'failed',
      error: 'Previous error',
    });

    // Send alert with same ID: should retry since previous status was 'failed'
    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: alertId,
      card: '4242',
      amount: 29.99,
      transactionDate: '2026-03-07',
    });

    assert.strictEqual(response.status, 200, 'Should accept retry of failed alert with 200');
    assert.ok(!response.data.duplicate, 'Should not indicate duplicate for failed retry');

    // The on-write trigger may already have moved `status` on, so only the retry's rewrite is asserted
    const doc = await firestore.get(`payments-disputes/${alertId}`);
    assert.strictEqual(doc.alert.card.last4, '4242', 'The retry should save the posted card');
    assert.strictEqual(doc.alert.unitAmount, 2999, 'The retry should save the posted amount');
    assert.notStrictEqual(doc.error, 'Previous error', 'The retry should replace the seeded error');
  });

  // Whether an alert that ended as `status`, its ids then in `saved` and what was done in `actions`, is
  // a duplicate when it comes again with the fields in `sent`. The test provider asks no payment service
  const isDuplicate = async ({ name, status = 'no-match', saved, actions = {}, sent }) => {
    const { http, firestore } = await emulator();
    const alertId = `_test-dispute-again-${name}`;
    await firestore.set(`payments-disputes/${alertId}`, { id: alertId, owner: null, status, actions, alert: { id: alertId, chargeId: null, paymentIntentId: null, ...saved } });

    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: alertId,
      card: '4242',
      amount: 29.99,
      transactionDate: '2026-03-07',
      processor: 'test',
      ...sent,
    });
    assertSuccess(response, `The alert "${name}" should be accepted`);

    return response.data.duplicate === true;
  };

  test('takes-a-failed-alert-again-unless-its-money-went-back', async () => {
    const { firestore } = await emulator();
    const failed = { status: 'failed', sent: { externalOrder: 'ch_test_again' } };
    const refunded = { refund: 'success', cancel: 'failed', email: 'success' };

    assert.strictEqual(await isDuplicate({ ...failed, name: 'refunded', actions: refunded }), true, 'A refund that was made is not made again');

    const { status, actions } = await firestore.get('payments-disputes/_test-dispute-again-refunded');
    assert.deepStrictEqual([status, actions], ['failed', refunded], 'And its record keeps what was done');

    assert.strictEqual(await isDuplicate({ ...failed, name: 'refund-refused', actions: { refund: 'failed', cancel: 'success', email: 'success' } }), false, 'One whose refund was refused is taken again');
    assert.strictEqual(await isDuplicate({ ...failed, name: 'before-the-refund', actions: { refund: 'pending', cancel: 'pending', email: 'success' } }), false, 'And so is one that failed before it');
  });

  test('takes-an-alert-that-matched-nothing-again-only-once-it-names-its-payment', async () => {
    const { firestore } = await emulator();

    assert.strictEqual(await isDuplicate({ name: 'repeat' }), true, 'A plain repeat stays a duplicate');
    assert.strictEqual(await isDuplicate({ name: 'same-charge', saved: { chargeId: 'ch_test_again' }, sent: { externalOrder: 'ch_test_again' } }), true, 'So does a repeat that names the charge the saved one had');
    assert.strictEqual(await isDuplicate({ name: 'resolved', status: 'resolved', sent: { externalOrder: 'ch_test_again' } }), true, 'And one whose money is already back');

    assert.strictEqual(await isDuplicate({ name: 'charge', sent: { externalOrder: 'ch_test_again' } }), false, 'One that names its charge now is taken again');
    assert.strictEqual(await isDuplicate({ name: 'intent', sent: { metadata: 'pi_test_again' } }), false, 'And so is one that names its PaymentIntent now');

    const doc = await firestore.get('payments-disputes/_test-dispute-again-charge');
    assert.strictEqual(doc.alert.chargeId, 'ch_test_again', 'And the charge it names is saved');
  });

  test('defaults-provider-to-chargeblast', async () => {
    const { http, firestore } = await emulator();
    const alertId = '_test-dispute-default-provider';

    // Send without provider query param
    const response = await http.as('none').post(`omega/payments/dispute-alert?key=${process.env.OMEGA_WEBHOOK_KEY}`, {
      id: alertId,
      card: '4242',
      amount: 9.99,
      transactionDate: '2026-01-15',
    });

    assertSuccess(response, 'Should accept without explicit provider param');

    const doc = await firestore.get(`payments-disputes/${alertId}`);
    assert.strictEqual(doc.provider, 'chargeblast', 'Provider should default to chargeblast');
  });
});
