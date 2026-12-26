/**
 * Test: every payments transition that owes the customer an email actually sends
 * one, and it names what they bought.
 *
 * The webhook pipeline runs no handler in an ordinary test run (`shouldRunHandlers` in
 * on-write.js), so each handler module is called DIRECTLY here. The REAL `ctx.email`
 * runs, brand, template data and MJML render included, and the assertions read the
 * mailer's testing-mode capture.
 *
 * An order email addresses a user DOCUMENT, so the send looks up no uid in Firestore.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const newSubscription = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/subscription/new-subscription.js'));
const purchaseCompleted = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/one-time/purchase-completed.js'));
const checkoutDeclined = loadHandler(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/subscription/checkout-declined.js'));
const capture = require('../../../dist/test/utils/email-capture.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');
const { ownMailer } = require('../../lib/_own-omega.js');

const UID = '_test-transition-order-emails';
const USER_DOC = {
  auth: { uid: UID, email: `${UID}@test.dev` },
  personal: { name: { first: 'Ordell' } },
};

/** The customer's one email. A handler ends once its email is out, so nothing is waited for. */
function theOneCaptured(omega) {
  const records = capture.readCaptured(omega).filter(({ to }) => to.includes(USER_DOC.auth.email));

  assert.strictEqual(records.length, 1, `the handler ended with its receipt out, got ${records.length} record(s)`);

  return records[0];
}

describe('Payment transitions send the order email their customer is owed', () => {
  test('a-new-subscription-emails-the-receipt-that-names-the-plan', async () => {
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

    const record = theOneCaptured(omega);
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

  test('a-one-time-purchase-emails-the-receipt-that-names-the-product', async () => {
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

    const record = theOneCaptured(omega);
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

  // The person writes the name on their record, and nobody has to have proved the address
  for (const [what, first, greeting] of [['the-name', 'Ordell', 'Hey Ordell, thanks for subscribing'], ['no-name-where-a-host-stands-in-its-place', 'evil.example.com', 'Thanks for subscribing']]) {
    test(`a-receipt-greets-by-${what}`, async () => {
      const { ctx, mails } = ownMailer();
      const after = { product: { id: 'premium', name: 'Premium' }, payment: { price: 4.99, frequency: 'monthly', provider: 'test' }, status: 'active' };

      await newSubscription({
        before: null,
        after,
        order: { id: '_test-order-greeting', type: 'subscription', unified: after, discount: null },
        uid: UID,
        userDoc: { ...USER_DOC, personal: { name: { first } } },
        ctx,
      });

      const [{ to, content: [{ value: html }] }] = await mails();
      assert.ok(html.includes(greeting), `the receipt opens with "${greeting}"`);
      assert.strictEqual(html.includes('evil'), false);
      assert.strictEqual(to[0].name, first === 'Ordell' ? first : undefined, 'and is addressed the same way');
    });
  }

  test('a-transition-that-owes-no-email-sends-none', async (t) => {
    const { omega, ctx } = await emulator();
    capture.clearCaptured(omega);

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
