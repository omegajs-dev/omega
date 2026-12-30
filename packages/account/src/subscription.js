/**
 * subscription: the facts of a subscription that take arithmetic, the same on every
 * surface. The raw data (product.id, status, trial, cancellation) is on the account itself.
 */

// The free plan, as a subscription's `product` holds it: an account's first, and the one it
// falls back to when a paid one is over
const FREE_PLAN = { id: 'basic', name: 'Basic' };

/** This moment, in the UNIX seconds a stored date holds. */
function now() {
  return Math.floor(Date.now() / 1000);
}

/**
 * When a subscription renews, or ends: the end of what is paid for, or of a claimed trial
 * where that is later. Not every provider names an end of the period while a trial runs.
 * @param {object} [subscription] - an account's `subscription`
 * @returns {number|null} a UNIX time in seconds, or null for one that names no date
 */
function renewalDate(subscription) {
  const { expires, trial } = subscription || {};
  const paid = expires?.timestampUNIX || 0;
  const tried = trial?.claimed ? trial.expires?.timestampUNIX || 0 : 0;

  return Math.max(paid, tried) || null;
}

/**
 * What an account may use right now.
 * @param {object} account - a `User`, or a plain account document
 * @param {object} [options]
 * @param {boolean} [options.stale] - whether the account is a kept one, which could not be
 *   read: its plan counts until the renewal date. One that was read goes by its `status`
 *   alone, since a renewal can reach the record hours after the date.
 * @returns {{ plan: string, active: boolean, trialing: boolean, cancelling: boolean, everPaid: boolean }}
 *   `plan` is 'basic' unless a paid one is `active`, which counts a trial and a plan that is
 *   cancelled with time left; `everPaid` once a payment has started
 */
function resolveSubscription(account, { stale = false } = {}) {
  const subscription = account?.subscription || {};
  const productId = subscription.product?.id || 'basic';
  const date = stale ? renewalDate(subscription) : null;
  const active = productId !== 'basic' && subscription.status === 'active' && (date === null || date > now());

  const trialing = active && !!subscription.trial?.claimed && subscription.trial.expires?.timestampUNIX > now();

  return {
    plan: active ? productId : 'basic',
    active,
    trialing,
    cancelling: active && !trialing && !!subscription.cancellation?.pending,
    everPaid: (subscription.payment?.startDate?.timestampUNIX || 0) > 0,
  };
}

/**
 * Whether a payment service will still take money for a subscription: a plan that runs, a
 * trial included, or one whose payment failed, which the service tries again. A plan that is
 * cancelled with time left, or given by hand, takes none.
 * @param {object} [subscription] - an account's `subscription`, or what a service says of one.
 *   One that names no product counts as paid for
 * @returns {boolean}
 */
function isCharged(subscription) {
  const { product, status, cancellation, payment } = subscription || {};

  if (!payment?.resourceId || product?.id === FREE_PLAN.id) {
    return false;
  }

  return status === 'suspended' || (status === 'active' && !cancellation?.pending);
}

/**
 * What a plan given by hand writes into a subscription: the plan, with its name, and the
 * status that makes it count at once, whatever ended the plan before it.
 * @param {{ id: string, name?: string }} product - the plan, a product of the brand's config
 * @param {object} [current] - the subscription as it stands. The number of a plan that no service
 *   charges for goes, or the given one would count as charged for good. Its pending
 *   cancellation goes too, or the given one would end on the old one's last day
 * @returns {{ product: { id: string, name: string }, status: string, payment?: { resourceId: null }, cancellation?: { pending: false } }}
 *   a product with no name takes its id
 */
function givenPlan({ id, name }, current) {
  const given = { product: { id, name: name || id }, status: 'active' };

  if (!current?.payment?.resourceId || isCharged(current)) {
    return given;
  }

  return {
    ...given,
    payment: { resourceId: null },
    ...(current.cancellation?.pending && { cancellation: { pending: false } }),
  };
}

module.exports = { FREE_PLAN, resolveSubscription, renewalDate, isCharged, givenPlan };
