/**
 * Test: Coinbase Commerce parseWebhook()
 * Unit tests for the Coinbase webhook provider's event categorization and routing
 * ([#642](https://github.com/Omega-JS-Stack/omega/issues/642)).
 *
 * Every Coinbase Commerce event is about a CHARGE, and a charge is one payment —
 * this API has no subscription of any kind — so the whole surface is the one-time
 * category. Mirrors paypal/parse-webhook.js for consistent coverage.
 *
 * The delivery itself is authenticated by the shared `?key=` param, in the route
 * (routes/payments/webhook/post.js), the one check every provider rides: nothing
 * here verifies Coinbase's X-CC-Webhook-Signature, and the body is read for
 * IDENTIFIERS only.
 */
const coinbaseProvider = require('../../../../dist/omega/routes/payments/webhook/providers/coinbase.js');
const Coinbase = require('../../../../dist/omega/libraries/payment/providers/coinbase.js');

const FIXTURE_CONFIRMED = require('../../../fixtures/coinbase/charge-confirmed.json');
const FIXTURE_PENDING = require('../../../fixtures/coinbase/charge-pending.json');
const FIXTURE_FAILED = require('../../../fixtures/coinbase/charge-failed.json');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

function parseWebhook(body) {
  return coinbaseProvider.parseWebhook({ body: body });
}

describe('Coinbase Commerce parseWebhook() event categorization', () => {
  // ─── isSupported() ───
  test('supports-charge-confirmed', async () => {
    assert.ok(coinbaseProvider.isSupported('charge:confirmed'), 'Should support charge:confirmed');
  });

  test('supports-charge-pending', async () => {
    assert.ok(coinbaseProvider.isSupported('charge:pending'), 'Should support charge:pending');
  });

  test('supports-charge-failed', async () => {
    assert.ok(coinbaseProvider.isSupported('charge:failed'), 'Should support charge:failed');
  });

  test('ignores-charge-created', async () => {
    // charge:created is our OWN intent call answering, not a payment:
    // processing it would write an order for a checkout nobody has paid for
    assert.ok(!coinbaseProvider.isSupported('charge:created'), 'charge:created is not a payment');
  });

  test('ignores-the-unresolved-lane', async () => {
    // Underpaid/overpaid charges wait on a MERCHANT decision, which nothing
    // here specifies yet: the same rule that keeps PayPal's
    // CAPTURE.REVERSED out of its list
    assert.ok(!coinbaseProvider.isSupported('charge:delayed'), 'charge:delayed needs its decision specified first');
    assert.ok(!coinbaseProvider.isSupported('charge:resolved'), 'charge:resolved needs its decision specified first');
  });

  test('ignores-an-unknown-event', async () => {
    assert.ok(!coinbaseProvider.isSupported('invoice:paid'), 'An event this provider does not know is not supported');
  });

  // ─── parseWebhook() ───
  test('confirmed-charge-is-a-one-time-purchase', async () => {
    const parsed = parseWebhook(FIXTURE_CONFIRMED);

    assert.strictEqual(parsed.eventId, '_test-evt-charge-confirmed', 'The event id is the ENVELOPE event\'s, not the delivery attempt\'s');
    assert.strictEqual(parsed.eventType, 'charge:confirmed');
    assert.strictEqual(parsed.category, 'one-time', 'A crypto charge is always a one-time purchase');
    assert.strictEqual(parsed.resourceType, 'charge');
    assert.strictEqual(parsed.resourceId, '00000000-0000-4000-8000-000000000001', 'The charge id is what the lookup keys on');
    assert.strictEqual(parsed.uid, '_test-coinbase-buyer', 'The uid rides in the charge metadata we set at creation');
  });

  test('the-charge-is-its-own-charge-id', async () => {
    // A one-time purchase has exactly one charge, so the money event's
    // dedupe id is the charge itself
    const parsed = parseWebhook(FIXTURE_CONFIRMED);

    assert.strictEqual(parsed.chargeId, parsed.resourceId, 'One purchase, one charge, one id');
  });

  test('no-coinbase-event-is-ever-a-refund', async () => {
    // Coinbase Commerce has no refund API and publishes no refund event:
    // returning crypto is a manual transfer that touches no record here
    for (const fixture of [FIXTURE_CONFIRMED, FIXTURE_PENDING, FIXTURE_FAILED]) {
      assert.strictEqual(parseWebhook(fixture).refundId, null, 'No delivery names a refund');
    }
  });

  test('pending-charge-enters-the-pipeline', async () => {
    // A detected-but-unconfirmed payment still writes its order (status
    // pending); it just detects no transition, so nothing is mailed for
    // money that has not settled
    const parsed = parseWebhook(FIXTURE_PENDING);

    assert.strictEqual(parsed.eventType, 'charge:pending');
    assert.strictEqual(parsed.category, 'one-time');
    assert.strictEqual(parsed.resourceId, '00000000-0000-4000-8000-000000000001');
    assert.strictEqual(parsed.uid, '_test-coinbase-buyer');
  });

  test('failed-charge-enters-the-pipeline', async () => {
    const parsed = parseWebhook(FIXTURE_FAILED);

    assert.strictEqual(parsed.eventType, 'charge:failed');
    assert.strictEqual(parsed.category, 'one-time');
    assert.strictEqual(parsed.resourceId, 'c1d2e3f4-aaaa-4bbb-8ccc-ddddeeeeffff');
    assert.strictEqual(parsed.uid, '_test-coinbase-buyer');
  });

  test('an-unsupported-event-carries-no-category', async () => {
    const parsed = parseWebhook({
      id: '_test-delivery-created',
      event: { id: '_test-evt-created', type: 'charge:created', data: { id: 'ch_x', metadata: { uid: 'u1' } } },
    });

    assert.strictEqual(parsed.category, null, 'No category means the route ignores it');
    assert.strictEqual(parsed.resourceId, null, 'And nothing is looked up for it');
  });

  test('rejects-a-payload-that-is-not-an-event', async () => {
    for (const body of [null, {}, { event: {} }, { event: { id: 'e1' } }, { event: { type: 'charge:confirmed' } }]) {
      let threw = false;

      try {
        parseWebhook(body);
      } catch (e) {
        threw = true;
        assert.match(e.message, /Invalid Coinbase Commerce webhook payload/, 'The refusal names the provider');
      }

      assert.ok(threw, `Should refuse: ${JSON.stringify(body)}`);
    }
  });

  test('the-raw-body-is-what-is-stored', async () => {
    // The webhook doc keeps the delivery as it arrived, and the library's
    // extractResource() has to find the charge inside THAT shape
    const parsed = parseWebhook(FIXTURE_CONFIRMED);

    assert.strictEqual(parsed.raw, FIXTURE_CONFIRMED, 'The envelope is stored whole');
    assert.strictEqual(Coinbase.extractResource(parsed.raw).id, '00000000-0000-4000-8000-000000000001', 'And the library reads its own envelope back out of it');
  });
});
