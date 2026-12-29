/**
 * The billing cadences, the months and days each one spans, the unit each renews
 * on, what a price comes to per month, what a yearly one saves, and which of them a
 * plan sells, for a browser surface: @omega.js/config's one copy of each, carried to
 * the bundle through this package's build (a published install has no @omega.js/config
 * of its own to import from).
 */
export { SUBSCRIPTION_CADENCES, MONTHS_PER_CADENCE, INTERVAL_PER_CADENCE, daysFor, pricePerMonth, soldCadences, annualSavingsPercent } from '@omega.js/config/payment-cadences';
