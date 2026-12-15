/**
 * Shared harness for the webhook-pipeline suites: the real payments-webhooks
 * trigger on a real instance (_own-omega.js), run in this process over a Firestore
 * and Auth of the run's own on the emulator (_own-firestore.js), so a case starts from
 * an exact prior state with no persona or payment history behind it, and the deployed
 * trigger never answers the same event first. `_`-prefixed: a helper, never a suite.
 */
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const onWrite = loadHandler(require.resolve('../../dist/omega/events/firestore/payments-webhooks/on-write.js'));
const { ownFirestore } = require('./_own-firestore.js');
const { ownOmega, ownContext } = require('./_own-omega.js');
const { failWrites } = require('./_firestore-faults.js');

// The brand config the transformers read products out of
const CONFIG = {
  payment: {
    products: [
      { id: 'basic', name: 'Basic', type: 'subscription' },
      { id: 'premium', name: 'Premium', type: 'subscription', prices: { monthly: 4.99 }, stripe: { productId: '_test_premium' } },
    ],
  },
};

/**
 * A Stripe-shaped active subscription: the test provider's payload shape
 *
 * @param {object} options - uid, orderId, resourceId
 * @returns {object}
 */
function subscriptionPayload({ uid, orderId, resourceId }) {
  const nowUNIX = Math.floor(Date.now() / 1000);

  return {
    id: resourceId,
    object: 'subscription',
    status: 'active',
    metadata: { uid: uid, orderId: orderId },
    cancel_at_period_end: false,
    current_period_start: nowUNIX,
    current_period_end: nowUNIX + 86400,
    start_date: nowUNIX,
    plan: { product: '_test_premium', interval: 'month' },
  };
}

/**
 * Run the real trigger over a pending webhook doc, and read back every document it left
 * @param {object} options - The event's `uid`, `orderId`, `resourceId`, `eventId`, `eventType`, `resourceType`, `category` and
 *   `refundId`, its `provider` (default: the test one), the `seed` documents by path, `authUids` (default: the subscriber)
 * @param {string|function|null} [options.failPath] - The path whose write fails, or a `(path, data) => boolean`
 * @param {object|null} [options.payload] - The resource the envelope carries (default: an active subscription)
 * @param {object|null} [options.raw] - The whole envelope, for a provider that nests its resource outside `data.object`
 * @param {boolean} [options.reporting] - false = no DSN, so `omega.sentry` is null
 * @param {number|null} [options.receivedUNIX] - The second the event ARRIVED, the staleness clock compared against the order
 * @param {boolean} [options.previouslyCompleted] - Whether this doc already completed once (a redelivery, or the retry sweep)
 * @returns {Promise<{ store: Map, logs: string[], captures: object[] }>}
 */
async function runTrigger({ uid, orderId, resourceId, eventId, eventType = 'customer.subscription.updated', resourceType = 'subscription', category = 'subscription', payload = null, raw = null, refundId = null, seed = {}, failPath = null, authUids = null, reporting = true, provider = 'test', receivedUNIX = null, previouslyCompleted = false } = {}) {
  const resource = payload || subscriptionPayload({ uid, orderId, resourceId });
  const envelope = raw || { id: eventId, type: eventType, data: { object: resource } };
  const webhookDoc = {
    id: eventId,
    provider: provider,
    status: 'pending',
    raw: envelope,
    owner: uid,
    event: { type: eventType, category: category, resourceType: resourceType, resourceId: resourceId, refundId: refundId },
    metadata: { created: { timestampUNIX: receivedUNIX || Math.floor(Date.now() / 1000) } },
  };

  const own = await ownFirestore({
    docs: { [`payments-webhooks/${eventId}`]: webhookDoc, ...seed },
    authUids: authUids || [uid],
  });

  if (failPath) {
    failWrites(own.admin, typeof failPath === 'function' ? failPath : (path) => path === failPath);
  }

  const omega = ownOmega({ config: CONFIG, admin: own.admin });
  const { ctx, logs } = ownContext(omega);

  // Sentry is a cloud, so its one handle on the instance is recorded rather than
  // run. An instance with no DSN has none, which `reporting: false` leaves as booted.
  const captures = [];

  if (reporting) {
    omega.sentry = { captureMessage: (message, context) => captures.push({ message, ...context }) };
  }

  // `before` is what the trigger reads to decide a doc is being REPROCESSED: a
  // redelivery, or the retry sweep putting a failed doc back to pending. Same doc
  // by default (no prior completion), the completed shape when a suite asks.
  const before = previouslyCompleted ? { ...webhookDoc, status: 'completed' } : webhookDoc;

  await onWrite({
    ctx,
    change: { before: { data: () => before }, after: { data: () => webhookDoc } },
    context: { params: { eventId: eventId } },
  });

  return { store: await own.all(), logs, captures };
}

module.exports = { CONFIG, subscriptionPayload, runTrigger };
