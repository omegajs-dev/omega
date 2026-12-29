/**
 * payment-cadences.js: the billing cadences a subscription product prices, in
 * the order the checkout lists them, the months and days each one spans, the
 * billing unit each renews on (and PayPal's upper-case name for it, both ways),
 * the one UTC step that moves a date by such units,
 * what a price comes to per month, what a yearly one saves,
 * and the one rule for which of them a plan sells.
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

// PayPal's upper-case name for each billing unit, read back to the unit
const INTERVAL_PER_PAYPAL_UNIT = Object.freeze(Object.fromEntries(
  Object.values(INTERVAL_PER_CADENCE).map((interval) => [interval.toUpperCase(), interval])
));

// The one UTC step per billing unit, so a date moves by the same instant on every machine
const STEP_PER_UNIT = Object.freeze({
  day: (moved, count) => moved.setUTCDate(moved.getUTCDate() + count),
  week: (moved, count) => moved.setUTCDate(moved.getUTCDate() + (count * 7)),
  month: (moved, count) => moved.setUTCMonth(moved.getUTCMonth() + count),
  year: (moved, count) => moved.setUTCFullYear(moved.getUTCFullYear() + count),
});

// A key's row in one of the tables above; a key it lacks, a prototype name included, throws
function rowOf(table, key, kind) {
  if (!Object.hasOwn(table, key)) {
    throw new Error(`Unknown ${kind} "${key}"`);
  }

  return table[key];
}

// A cadence's row; the config load refuses any other cadence
function cadenceRow(table, cadence) {
  return rowOf(table, cadence, 'cadence');
}

// A billing unit's row, case-strict
function unitRow(table, unit) {
  return rowOf(table, unit, 'billing unit');
}

/**
 * The billing unit a cadence renews on.
 * @param {string} cadence - one of SUBSCRIPTION_CADENCES
 * @returns {string} 'day', 'week', 'month' or 'year'
 * @throws {Error} on a cadence the table lacks
 */
function intervalFor(cadence) {
  return cadenceRow(INTERVAL_PER_CADENCE, cadence);
}

/**
 * The billing unit a cadence renews on, as PayPal names it.
 * @param {string} cadence - one of SUBSCRIPTION_CADENCES
 * @returns {string} 'DAY', 'WEEK', 'MONTH' or 'YEAR'
 * @throws {Error} on a cadence the table lacks
 */
function paypalIntervalFor(cadence) {
  return intervalFor(cadence).toUpperCase();
}

/**
 * A PayPal billing unit read back as ours.
 * @param {string} paypalUnit - 'DAY', 'WEEK', 'MONTH' or 'YEAR'
 * @returns {string} 'day', 'week', 'month' or 'year'
 * @throws {Error} on any other unit
 */
function intervalFromPaypal(paypalUnit) {
  return unitRow(INTERVAL_PER_PAYPAL_UNIT, paypalUnit);
}

/**
 * The cadence a billing unit renews on, as Stripe and Chargebee name the unit.
 * @param {string} unit - 'day', 'week', 'month' or 'year'
 * @returns {string} one of SUBSCRIPTION_CADENCES
 * @throws {Error} on any other unit
 */
function cadenceFor(unit) {
  return unitRow(CADENCE_PER_INTERVAL, unit);
}

/**
 * How many days one billing period of a cadence runs.
 * @param {string} cadence - one of SUBSCRIPTION_CADENCES
 * @returns {number}
 * @throws {Error} on a cadence the table lacks
 */
function daysFor(cadence) {
  return cadenceRow(DAYS_PER_CADENCE, cadence);
}

/**
 * What a price comes to per month, rounded UP to the smallest unit, so a page never
 * names less than what is paid (7900 a year is 659).
 * @param {number} unitAmount - the cadence's price
 * @param {string} cadence - one of SUBSCRIPTION_CADENCES
 * @returns {number} a whole number in the smallest unit
 * @throws {Error} on a cadence the table lacks
 */
function pricePerMonth(unitAmount, cadence) {
  return Math.ceil(unitAmount / cadenceRow(MONTHS_PER_CADENCE, cadence));
}

/**
 * A date moved by whole billing units, in UTC, so the result is the same instant
 * on every machine. A month past a short month's end rolls over (Jan 31 plus
 * one month is Mar 3, or Mar 2 in a leap year).
 * @param {Date|string|number} date - where to start
 * @param {string} unit - 'day', 'week', 'month' or 'year'
 * @param {number} [count] - how many units, negative to move back
 * @returns {Date} a new Date
 * @throws {Error} on any other unit
 */
function addInterval(date, unit, count = 1) {
  const step = unitRow(STEP_PER_UNIT, unit);
  const moved = new Date(date);

  step(moved, count);

  return moved;
}

/**
 * The cadences a plan sells: those it prices above 0. A plan selling none is free.
 * @param {object} [unitAmount] - the plan's prices, by cadence; none sells nothing
 * @returns {Array<string>} in SUBSCRIPTION_CADENCES order
 */
function soldCadences(unitAmount) {
  return SUBSCRIPTION_CADENCES.filter((cadence) => unitAmount?.[cadence] > 0);
}

/**
 * What a plan's yearly price saves over twelve monthly ones, in whole per cent.
 * @param {object} [unitAmount] - the plan's prices, by cadence
 * @returns {number} 0 for a plan that saves nothing or does not sell both
 */
function annualSavingsPercent(unitAmount) {
  const sold = soldCadences(unitAmount);
  if (!sold.includes('monthly') || !sold.includes('annually')) return 0;

  const aYearOfMonths = unitAmount.monthly * MONTHS_PER_CADENCE.annually;

  return Math.max(0, Math.round(((aYearOfMonths - unitAmount.annually) * 100) / aYearOfMonths));
}

module.exports = {
  SUBSCRIPTION_CADENCES,
  MONTHS_PER_CADENCE,
  INTERVAL_PER_CADENCE,
  intervalFor,
  paypalIntervalFor,
  intervalFromPaypal,
  cadenceFor,
  daysFor,
  pricePerMonth,
  addInterval,
  soldCadences,
  annualSavingsPercent,
};
