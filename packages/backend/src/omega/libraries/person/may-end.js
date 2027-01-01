/**
 * Whether an account may end: the one list of checks (docs/backend/personal-data.md). Deleting
 * asks all of it, turning off and the free plan ask its check of the plans alone.
 *
 * Each check answers `{ code, message }`, or null when nothing stands in the way. What a payment
 * service says counts: omega's books only name the plan to ask about. A database that cannot
 * answer is lookUp()'s 503, and so is a service, which the words then name to an admin.
 */
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { FREE_PLAN, isCharged } = require('../../helpers/account.js');
const { lookUp } = require('../look-up.js');
const { liveStanding } = require('../payment/live-subscription.js');
const { paymentProvider } = require('../payment/providers/index.js');

// How long a checkout can be paid whose service named no end: the longest Stripe keeps one open
const CHECKOUT_SECONDS = 24 * 60 * 60;

/**
 * The first thing that keeps an account from being deleted.
 * @param {object} options - As runningPlan() takes them
 * @returns {Promise<{ code: string, message: string }|null>}
 */
async function whatStandsInTheWay(options) {
  return await runningPlan(options) || openCheckout(options);
}

/**
 * The first plan a payment service still charges the account for.
 * @param {object} options
 * @param {object} options.ctx - The Context to log through
 * @param {object} options.omega - The Omega instance
 * @param {string} options.uid - The account
 * @param {object|null} options.record - Its stored record, or null when it has none
 * @param {boolean} options.isOwn - Whether the person asks for themselves
 * @returns {Promise<{ code: string, message: string }|null>}
 */
async function runningPlan({ ctx, omega, uid, record, isOwn }) {
  const { admin } = omega.firebase;

  for (const { provider, resourceId, name } of await lookUp(() => openPlans({ admin, uid, record }))) {
    // An old record can name a service omega does not know
    const service = paymentProvider(provider)?.name || provider;
    const standing = await lookUp(
      () => liveStanding(provider, resourceId, { admin, ctx, config: omega.config }),
      isOwn
        ? `We could not check whether your plan ${name} is still being charged. Try again in a moment. If it stays this way, contact us.`
        : `${service} could not be asked whether it still charges this account for ${name} (${resourceId}), so nothing was changed. Try again in a moment. If it stays this way, check the key of ${service} in the .env.`,
    );

    if (standing && isCharged({ ...standing, payment: { resourceId } })) {
      ctx.log(`May not end: plan-running (${provider} ${resourceId})`);

      return {
        code: 'plan-running',
        message: isOwn
          ? `Your plan ${name} is still being charged. Cancel it on your billing page, then your account can be deleted. If it is not there, contact us.`
          : `${service} still charges this account for ${name} (${resourceId}). Cancel that plan first: "Cancel plan" on the users page, or at ${service} itself.`,
      };
    }
  }

  return null;
}

/**
 * The checkout of the account that can be paid the longest, while one still can.
 * @param {object} options - As runningPlan() takes them
 * @returns {Promise<{ code: string, message: string }|null>}
 */
function openCheckout({ ctx, omega, uid, isOwn }) {
  return lookUp(async () => {
    const { docs } = await omega.firebase.admin.firestore().collection('payments-intents')
      .where('owner', '==', uid)
      .where('status', '==', 'pending')
      .get();
    const [last] = docs
      .map((doc) => ({ orderId: doc.id, provider: doc.data().provider, endUNIX: endOf(doc.data()) }))
      .sort((a, b) => b.endUNIX - a.endUNIX);

    if (!last || last.endUNIX <= stamp().timestampUNIX) {
      return null;
    }

    const time = new Date(last.endUNIX * 1000).toUTCString();

    ctx.log(`May not end: checkout-open (${last.provider} ${last.orderId})`);

    return {
      code: 'checkout-open',
      message: isOwn
        ? `A checkout you opened can still be paid until ${time}. Your account can be deleted after that.`
        : `A checkout of this account at ${paymentProvider(last.provider).name} can still be paid until ${time}. Try again after that.`,
    };
  });
}

/** Until when a checkout can be paid: Stripe, Chargebee and Coinbase name it, PayPal does not. */
function endOf({ raw, metadata }) {
  return raw?.expires_at
    ? stamp(raw.expires_at).timestampUNIX
    : metadata.created.timestampUNIX + CHECKOUT_SECONDS;
}

/**
 * The plans to ask about, each once: the one on the record and those among the person's orders,
 * which can name a plan that the record lost, but for the ones called cancelled there. Then
 * those of their payment events that omega could not book, which may stand in neither.
 * @returns {Promise<Array<{ provider: string, resourceId: string, name: string }>>}
 */
async function openPlans({ admin, uid, record }) {
  const dataOf = async (collection, field, value) => {
    const { docs } = await admin.firestore().collection(collection)
      .where('owner', '==', uid)
      .where(field, '==', value)
      .get();

    return docs.map((doc) => doc.data());
  };
  const [orders, failures] = await Promise.all([
    dataOf('payments-orders', 'type', 'subscription'),
    dataOf('payments-webhooks', 'status', 'failed'),
  ]);
  const unbooked = failures
    .filter(({ event }) => event?.category === 'subscription')
    .map(({ provider, event }) => ({ payment: { provider, resourceId: event.resourceId } }));
  const plans = new Map();

  for (const subscription of [record?.subscription, ...orders.map(({ unified }) => unified), ...unbooked]) {
    const { provider, resourceId } = subscription?.payment || {};

    // One given by hand is at no payment service
    if (!provider || !resourceId || subscription.status === 'cancelled') {
      continue;
    }

    const key = `${provider} ${resourceId}`;
    // A plan with no name is called by its number
    const { id, name = resourceId } = subscription.product || {};

    // The free plan given by hand stands on the record of whoever still pays: the order names theirs
    if (!plans.has(key) || plans.get(key).id === FREE_PLAN.id) {
      plans.set(key, { provider, resourceId, id, name });
    }
  }

  return [...plans.values()];
}

module.exports = { whatStandsInTheWay, runningPlan };
