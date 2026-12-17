/**
 * payment-cadences.js: the billing cadences a subscription product prices, in
 * the order the checkout lists them, and the months each one spans. A one-time
 * product prices `once` instead. The config validator, the pricing composer, the
 * backend's Chargebee library and, through @omega.js/client, the browser read these.
 */

const SUBSCRIPTION_CADENCES = Object.freeze(['daily', 'weekly', 'monthly', 'annually']);

// A cadence's price over this is its monthly equivalent
const MONTHS_PER_CADENCE = Object.freeze({ daily: 1 / 30, weekly: 1 / 4, monthly: 1, annually: 12 });

module.exports = { SUBSCRIPTION_CADENCES, MONTHS_PER_CADENCE };
