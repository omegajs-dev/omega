/**
 * Test: every payments transition that owes the customer an email actually sends
 * one, and it names what they bought
 * ([#774](https://github.com/Omega-JS-Stack/omega/issues/774)).
 *
 * Until the mailer grew its testing-mode capture there was no way to assert this
 * offline: the webhook pipeline gates its whole handler dispatch on
 * `ctx.isTesting()` (`shouldRunHandlers` in on-write.js — a coarse gate that also
 * covers payment analytics and the marketing sync, so it is NOT the email seam and
 * stays), and the webhook suites could only count the `handler skipped (testing
 * mode)` log line. The product name a receipt exists to state
 * ([#668](https://github.com/Omega-JS-Stack/omega/issues/668)) was proved by
 * nothing.
 *
 * So the transition is driven the way the framework already drives one in a test:
 * the handler module is called DIRECTLY, exactly as
 * `purchase-failed-handler.test.js` and `transition-promo-lines.test.js` do. What
 * changes here is that the email door is NOT swapped — the REAL `ctx.email`
 * runs, through the real brand, the real template data and the real MJML render,
 * and the capture is what the assertions read.
 *
 * Plain-node (no emulator, no network): an order email addresses a user DOCUMENT,
 * so the send resolves no uid against Firestore and touches nothing but the store.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const newSubscription = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/subscription/new-subscription.js'));
const purchaseCompleted = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/one-time/purchase-completed.js'));
const checkoutDeclined = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/subscription/checkout-declined.js'));
const capture = require('../../../dist/test/utils/email-capture.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');

const UID = '_test-transition-order-emails';
const USER_DOC = {
  auth: { uid: UID, email: `${UID}@test.dev` },
  personal: { name: { first: 'Ordell' } },
};

// The handlers dispatch their send fire-and-forget (on-write.js never awaits one),
// so a case waits for the record to land, the way the pipeline's own caller sees it.
const CAPTURE_WAIT = { timeout: 10000, interval: 50 };

describe('Payment transitions send the order email their customer is owed (#774)', () => {
  test('a-new-subscription-emails-the-receipt-that-names-the-plan', async (t) => {
    const { omega, ctx } = await emulator();
    capture.clearCaptured(omega);

    const after = {
      product: { id: 'premium', name: 'Premium' },
      payment: { price: 4.99, frequency: 'monthly', provider: 'test' },
      status: 'active',
    };

    await newSubscription({
      before: { product: { id: 'basic', name: 'Basic' }, status: 'active' },
      after,
      order: {
        id: '_test-order-subscription',
        type: 'subscription',
        unified: after,
        discount: null,
      },
      uid: UID,
      userDoc: USER_DOC,
      ctx,
    });

    const [record] = await t.waitFor(() => {
      const records = capture.readCaptured(omega);
      assert.ok(records.length >= 1, `the receipt was captured, got ${records.length} record(s)`);
      return records;
    }, CAPTURE_WAIT);
    const brandName = omega.config.brand.name;

    assert.deepStrictEqual(record.to, [USER_DOC.auth.email], 'the receipt goes to the subscriber');
    assert.strictEqual(record.template, 'order', 'on the order template');
    assert.match(record.subject, /Premium order #_test-order-subscription/, `the subject names the plan and the order, got: ${record.subject}`);

    // The one thing a receipt exists to state, and the line that tells a
    // subscription apart from a one-time buy.
    assert.match(record.summary, new RegExp(`${brandName} Premium`), `the summary names the product, got: ${record.summary}`);
    assert.match(record.summary, /Billed monthly/, `and how it bills, got: ${record.summary}`);
    assert.match(record.summary, /Total paid today \$4\.99/, `and what was charged, got: ${record.summary}`);

    capture.clearCaptured(omega);
  });

  test('a-one-time-purchase-emails-the-receipt-that-names-the-product', async (t) => {
    const { omega, ctx } = await emulator();
    capture.clearCaptured(omega);

    const after = {
      product: { id: 'credits-100', name: '100 Credits' },
      payment: { price: 9.99, provider: 'test', resourceId: '_test-charge' },
      status: 'completed',
    };

    await purchaseCompleted({
      before: null,
      after,
      order: {
        id: '_test-order-one-time',
        type: 'one-time',
        unified: after,
        discount: null,
      },
      uid: UID,
      userDoc: USER_DOC,
      ctx,
    });

    const [record] = await t.waitFor(() => {
      const records = capture.readCaptured(omega);
      assert.ok(records.length >= 1, `the receipt was captured, got ${records.length} record(s)`);
      return records;
    }, CAPTURE_WAIT);
    const brandName = omega.config.brand.name;

    assert.deepStrictEqual(record.to, [USER_DOC.auth.email], 'the receipt goes to the buyer');
    assert.strictEqual(record.template, 'order');
    assert.match(record.subject, /100 Credits order #_test-order-one-time/, `the subject names the product, got: ${record.subject}`);

    // The product row names the product, never the order id the header
    // already prints.
    assert.match(record.summary, new RegExp(`${brandName} 100 Credits`), `the summary names the product, got: ${record.summary}`);
    assert.match(record.summary, /One-time purchase/, `and says it is not a subscription, got: ${record.summary}`);
    assert.match(record.summary, /Total paid today \$9\.99/, `and what was charged, got: ${record.summary}`);

    capture.clearCaptured(omega);
  });

  test('a-transition-that-owes-no-email-sends-none', async (t) => {
    const { omega, ctx } = await emulator();
    capture.clearCaptured(omega);

    // A send is dispatched inside the handler and lands later, so the case
    // counts dispatches, the step's own signal, instead of waiting out a landing.
    const send = t.mock.method(ctx.email, 'send');

    // checkout-declined is log-only on purpose: the customer is standing at the
    // checkout watching the decline, and the dunning copy its cousin sends is
    // addressed to somebody mid-subscription. An empty capture is the
    // only thing that can prove a deliberate silence.
    await checkoutDeclined({
      before: { product: { id: 'basic', name: 'Basic' }, status: 'active' },
      after: { product: { id: 'premium', name: 'Premium' }, status: 'suspended' },
      order: { id: '_test-order-declined', type: 'subscription' },
      uid: UID,
      userDoc: USER_DOC,
      ctx,
    });

    assert.strictEqual(send.mock.callCount(), 0, 'a log-only transition dispatches no send');
    assert.deepStrictEqual(capture.readCaptured(omega), [], 'so it emails nobody');
  });
});
