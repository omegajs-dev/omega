/**
 * A persona's subscription, resolved against the brand catalog: the real paid
 * plan, its price and cadence, the term it is on, the provider record a real
 * purchase leaves, and the event that last wrote it.
 */

const { daysFor } = require('@omega.js/config');
const { brandCurrency } = require('../omega/libraries/payment/money.js');
const {
  DEFAULT_TRIAL_DAYS,
  getCycleExpires,
  getTrialExpires,
  getPastExpires,
} = require('./persona-dates.js');
const { stamp } = require('@omega.js/client/modules/stamp.js');

/**
 * Resolve the first paid subscription product from config
 * Falls back to 'premium' if no config or no paid products found
 *
 * PAID means the catalog SELLS it: a plan with prices. The free tier is not
 * always named `basic` (a brand may call it `reader`), and a persona seeded onto
 * a free tier that the seeder believed was paid carries no price to quote.
 */
function getFirstPaidProduct(config) {
  const products = config?.payment?.products || [];
  const paid = products.find(p => p.type === 'subscription' && p.id !== 'basic' && p.unitAmount);
  return paid
    ? { id: paid.id, name: paid.name }
    : { id: 'premium', name: 'Premium' };
}

/**
 * Resolve what a plan costs and how often it bills, from the brand's own catalog:
 * the cadence it is listed at first, the price carried there, and the currency the
 * brand sells in. A seeded purchase can so never quote a number the brand does not
 * sell. No catalog, or a plan with no prices, resolves to nulls, never a hand-typed
 * figure that would drift.
 *
 * @param {object} [config] - @omega.js/backend config
 * @param {string} productId - Product id to price
 * @returns {{ frequency: string|null, unitAmount: number|null, currency: string|null }}
 */
function getPlanPricing(config, productId) {
  const product = (config?.payment?.products || []).find(p => p.id === productId);
  const sold = product?.unitAmount || {};
  const frequency = Object.keys(sold)[0] || null;

  return {
    frequency,
    unitAmount: frequency ? sold[frequency] : null,
    currency: frequency ? brandCurrency(config) : null,
  };
}

/**
 * Resolve a seeded subscription against the brand catalog, for BOTH the account
 * definitions and the order fixtures, so a persona and its purchase record agree:
 * the placeholder `premium` becomes the first paid plan; a persona that BOUGHT
 * one (held or lapsed from) gets that plan's price and cadence; a LIVE term ends
 * with its billing cycle, or with the TRIAL when still inside it.
 *
 * @param {object} [subscription] - The persona's seeded subscription block
 * @param {object} [config] - @omega.js/backend config
 * @returns {object} Resolved copy (the input is never mutated)
 */
function resolveSeededSubscription(subscription, config) {
  const resolved = JSON.parse(JSON.stringify(subscription || {}));

  if (!resolved.product) {
    return resolved;
  }

  const paidProduct = getFirstPaidProduct(config);

  if (resolved.product.id === 'premium') {
    resolved.product.id = paidProduct.id;
    resolved.product.name = paidProduct.name;
  }

  const payment = resolved.payment || {};
  const boughtSomething = resolved.product.id !== 'basic'
    || Boolean(payment.provider || payment.resourceId || payment.orderId);

  if (!boughtSomething) {
    return resolved;
  }

  // The plan that was bought: the one being held, or (for a persona whose term
  // ran out and dropped it back to basic) the paid plan it lapsed from.
  const planId = resolved.product.id !== 'basic' ? resolved.product.id : paidProduct.id;
  const pricing = getPlanPricing(config, planId);

  // A plan the catalog does not price (a project's own persona, a brand with no
  // catalog) is left exactly as seeded: nulls are not billing data, so none are
  // written, not even onto a persona that already carries a payment record.
  if (!pricing.frequency) {
    return resolved;
  }

  resolved.payment = {
    ...payment,
    frequency: payment.frequency || pricing.frequency,
    unitAmount: payment.unitAmount ?? pricing.unitAmount,
    currency: payment.currency ?? pricing.currency,
  };

  // Only a running term is re-dated: a lapsed persona's expired term is the
  // state it exists to represent. A PENDING cancellation takes effect when that
  // term ends (stripe.js resolveCancellation dates it at the period end), so it
  // follows the term here rather than drifting away from it.
  const nowUNIX = Math.floor(Date.now() / 1000);
  if (resolved.trial?.claimed && resolved.expires?.timestampUNIX > nowUNIX) {
    // A term still INSIDE its free trial ends when the TRIAL does. The two dates
    // being equal is the signal routes/payments/cancel/_is-trialing.js reads to
    // tell a running trial from a converted one, so both come off the trial the
    // catalog offers on this plan.
    const product = (config?.payment?.products || []).find((p) => p.id === planId);

    resolved.expires = getTrialExpires(product?.trial?.days);
    resolved.trial.expires = { ...resolved.expires };
  } else if (resolved.expires?.timestampUNIX > nowUNIX) {
    resolved.expires = getCycleExpires(resolved.payment.frequency);
  }

  if (resolved.cancellation?.pending && resolved.expires) {
    resolved.cancellation.date = { ...resolved.expires };
  }

  // The event that last wrote this subscription, only on a record that names a
  // provider, and named by the persona's own state (getLastWrite). Stamped after
  // the re-dating above, so the date reads the FINAL term and frequency.
  if (resolved.payment.provider && !resolved.payment.updatedBy) {
    resolved.payment.updatedBy = getLastWrite(resolved);
  }

  return resolved;
}

/**
 * The provider record a REAL subscription leaves on the user doc, for a persona
 * bought through the TEST provider: the shape the unified transform writes
 * (libraries/payment/providers/stripe.js toUnifiedSubscription, stamped `test`).
 * `frequency`, `unitAmount`, `currency` and `updatedBy` are deliberately absent:
 * resolveSeededSubscription fills them from the catalog and the persona's state.
 * @param {string} key - The persona key; names the provider resource and its order
 * @param {object} [options]
 * @param {object} [options.startDate] - When the subscription began (default: a year ago)
 * @param {boolean} [options.order] - Whether a purchase record stands behind it (default: true)
 * @returns {object} The subscription's `payment` block
 */
function getTestPayment(key, options) {
  options = options || {};

  return {
    provider: 'test',
    ...(options.order === false ? {} : { orderId: `_test-order-${key}` }),
    resourceId: `sub_test_${key.replace(/-/g, '_')}`,
    startDate: options.startDate || getPastExpires(1),
  };
}

/**
 * The webhook event that last wrote a subscription in this state: a real
 * subscription is always stamped with one (`payment.updatedBy`, which the email
 * library reads as the customer's last payment date: libraries/email/constants.js
 * `user_subscription_payment_last_date`). The state IS the answer, so it is
 * derived rather than typed onto every persona.
 *
 * @param {object} subscription - The persona's resolved subscription
 * @returns {object} The `payment.updatedBy` block
 */
function getLastWrite(subscription) {
  let name = 'invoice.payment_succeeded';

  if (subscription.status === 'suspended') {
    name = 'invoice.payment_failed';
  } else if (subscription.status === 'cancelled') {
    name = 'customer.subscription.deleted';
  } else if (subscription.cancellation?.pending) {
    name = 'customer.subscription.updated';
  } else if (subscription.trial?.claimed) {
    name = 'customer.subscription.created';
  }

  // The DATE follows the state: a dead term's last write landed when it ended,
  // a running trial's when the trial began, a live term's when its cycle opened.
  // The email layer prints this stamp as the last payment date
  // (libraries/email/constants.js), so "now" would be wrong for a dead term.
  const nowUNIX = Math.floor(Date.now() / 1000);
  const expires = subscription.expires;
  let date;
  if (!expires?.timestampUNIX) {
    date = stamp();
  } else if (expires.timestampUNIX <= nowUNIX) {
    date = stamp(expires.timestampUNIX);
  } else if (subscription.trial?.claimed) {
    date = stamp(expires.timestampUNIX - (DEFAULT_TRIAL_DAYS * 86400));
  } else {
    date = stamp(expires.timestampUNIX - (daysFor(subscription.payment?.frequency) * 86400));
  }

  return {
    event: { name, id: `evt_test_${name.replace(/[.]/g, '_')}` },
    date,
  };
}

module.exports = {
  getFirstPaidProduct,
  getPlanPricing,
  resolveSeededSubscription,
  getTestPayment,
  getLastWrite,
};
