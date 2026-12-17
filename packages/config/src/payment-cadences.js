/**
 * payment-cadences.js: the billing cadences a subscription product prices, in
 * the order the checkout lists them, the months and days each one spans, the
 * billing unit each renews on, and the one rule for which of them a plan sells.
 * A one-time product prices `once` instead. The config validator, the pricing
 * composer, the backend and, through @omega.js/client, the browser read these.
 */

const SUBSCRIPTION_CADENCES = Object.freeze(['daily', 'weekly', 'monthly', 'annually']);

// A cadence's price over this is its monthly equivalent
const MONTHS_PER_CADENCE = Object.freeze({ daily: 1 / 30, weekly: 1 / 4, monthly: 1, annually: 12 });

// How long one billing period of each cadence runs
const DAYS_PER_CADENCE = Object.freeze({ daily: 1, weekly: 7, monthly: 30, annually: 365 });

// The billing unit each cadence renews on, as Stripe and Chargebee name it
const INTERVAL_PER_CADENCE = Object.freeze({ daily: 'day', weekly: 'week', monthly: 'month', annually: 'year' });

// The same table read back: a provider's billing unit to its cadence
const CADENCE_PER_INTERVAL = Object.freeze(Object.fromEntries(
  Object.entries(INTERVAL_PER_CADENCE).map(([cadence, interval]) => [interval, cadence])
));

/**
 * The cadences a plan sells: those it prices above 0. A plan selling none is free.
 * @param {object} [prices] - the plan's prices, by cadence; none sells nothing
 * @returns {Array<string>} in SUBSCRIPTION_CADENCES order
 */
function soldCadences(prices) {
  return SUBSCRIPTION_CADENCES.filter((cadence) => prices?.[cadence] > 0);
}

module.exports = {
  SUBSCRIPTION_CADENCES,
  MONTHS_PER_CADENCE,
  DAYS_PER_CADENCE,
  INTERVAL_PER_CADENCE,
  CADENCE_PER_INTERVAL,
  soldCadences,
};
