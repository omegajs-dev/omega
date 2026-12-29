/**
 * Test: a yearly plan is still a yearly one once the test provider ended it.
 *
 * A cancel, a refund and a dispute each have the test provider write the event a real
 * service would send, and the pipeline takes the plan's cadence out of that event. So the
 * event has to name the cadence of the plan the person holds.
 *
 * Each runs over a Firestore of the case's own (_own-firestore.js), and the event it left
 * goes through the real trigger (_webhook-harness.js).
 */
const { CONFIG, runTrigger, subscriberDocs, paidSubscription } = require('../../../lib/_webhook-harness.js');
const { ownFirestore } = require('../../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../../lib/_own-omega.js');
const cancelProvider = require('../../../../dist/omega/routes/payments/cancel/providers/test.js');
const refundProvider = require('../../../../dist/omega/routes/payments/refund/providers/test.js');
const disputes = require('../../../../dist/omega/events/firestore/payments-disputes/providers/test.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const UID = '_test-provider-cadence-uid';
const EMAIL = '_test.provider-cadence@example.com';
const ORDER_ID = '1212-1212-1212';
const RESOURCE_ID = '_test-provider-cadence-sub';

// The harness's brand, which sells Premium by the year too
const products = CONFIG.payment.products.map((product) => (product.id === 'premium' ? { ...product, unitAmount: { monthly: 499, annually: 4999 } } : product));
const config = { payment: { ...CONFIG.payment, products } };

/** A yearly Premium subscriber: the account, and the order it was bought by */
function yearlySubscriber() {
  const { payment, ...subscription } = paidSubscription({ resourceId: RESOURCE_ID, orderId: ORDER_ID, provider: 'test' });
  const yearly = { ...subscription, payment: { ...payment, frequency: 'annually', unitAmount: 4999 } };
  const docs = subscriberDocs({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID, provider: 'test', subscription: yearly });

  docs[`users/${UID}`].auth.email = EMAIL;

  return docs;
}

// Each way the test provider ends a plan, handed the subscription and a ctx
const ENDS = {
  'a cancel': (subscription, ctx) => cancelProvider.cancelAtPeriodEnd({ resourceId: RESOURCE_ID, uid: UID, subscription, ctx }),
  'a refund': (subscription, ctx) => refundProvider.processRefund({ resourceId: RESOURCE_ID, uid: UID, subscription, ctx }),
  'a dispute': async (subscription, ctx) => {
    const alert = { id: '_test-provider-cadence-alert', unitAmount: 4999, currency: 'USD', card: { last4: disputes.TEST_CARD_LAST4 }, customerEmail: EMAIL };

    await disputes.processDispute(await disputes.searchAndMatch(alert, ctx), alert, ctx);
  },
};

describe('A yearly plan the test provider ended', () => {
  for (const [what, end] of Object.entries(ENDS)) {
    test(`is still a yearly one after ${what}, on the account and on its order`, async () => {
      const seed = yearlySubscriber();
      const own = await ownFirestore({ docs: seed, authUids: [UID] });

      await end(seed[`users/${UID}`].subscription, ownContext(ownOmega({ config, admin: own.admin })).ctx);

      const [event] = [...await own.all()].filter(([docPath]) => docPath.startsWith('payments-webhooks/')).map(([, data]) => data);
      const { store } = await runTrigger({ uid: UID, orderId: ORDER_ID, resourceId: RESOURCE_ID, eventId: event.id, eventType: event.event.type, raw: event.raw, seed, config });

      assert.strictEqual(store.get(`payments-webhooks/${event.id}`).status, 'completed', 'the pipeline took the event');
      assert.deepStrictEqual(
        [store.get(`users/${UID}`).subscription, store.get(`payments-orders/${ORDER_ID}`).unified].map(({ payment }) => payment.frequency),
        ['annually', 'annually'],
      );
    });
  }
});
