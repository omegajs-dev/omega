/**
 * The dates a seeded persona carries, in the { timestamp, timestampUNIX } shape
 * every date on a user doc wears: billing-cycle and trial ends, past terms, and
 * the recent history (days or hours back) a persona has lived.
 */

// How long each billing cadence runs: the SAME periods the test provider's
// fabricated subscriptions are given (routes/payments/intent/providers/test.js
// FREQUENCY_TO_PERIOD), so a seeded term matches what a real cycle records.
const CYCLE_DAYS = { daily: 1, weekly: 7, monthly: 30, annually: 365 };

/**
 * Helper to create the expiration date of the billing cycle a live paid
 * subscription is currently in: a real term runs to the end of the cycle it is
 * billed on, never to a date a decade out no provider would ever record.
 * User() checks subscription.expires to determine if subscription is active
 * If expires is in the past (or default 1970), subscription gets downgraded to basic
 *
 * @param {string} [frequency] - Billing cadence ('monthly', 'annually', ...)
 */
function getCycleExpires(frequency = 'monthly') {
  const days = CYCLE_DAYS[frequency] || CYCLE_DAYS.monthly;
  const cycleEnd = new Date(Date.now() + (days * 86400 * 1000));
  return {
    timestamp: cycleEnd.toISOString(),
    timestampUNIX: Math.floor(cycleEnd.getTime() / 1000),
  };
}

// How long a seeded trial runs when the plan it is on names no length of its own:
// the trial the framework's own catalogs offer.
const DEFAULT_TRIAL_DAYS = 14;

/**
 * Helper to create the expiration date of a trial that is still RUNNING: a
 * subscription inside its free trial ends when the trial does (the providers
 * bill nothing until then: routes/payments/intent/providers/test.js sets
 * `current_period_end` to `trial_end`), so this dates BOTH `trial.expires` and
 * the subscription's own `expires`.
 *
 * @param {number} [days] - Trial length in days (the plan's `trial.days`)
 */
function getTrialExpires(days) {
  const trialEnd = new Date(Date.now() + ((days || DEFAULT_TRIAL_DAYS) * 86400 * 1000));
  return {
    timestamp: trialEnd.toISOString(),
    timestampUNIX: Math.floor(trialEnd.getTime() / 1000),
  };
}

/**
 * Helper to create a past expiration date for expired subscriptions
 */
function getPastExpires(years = 1) {
  const pastDate = new Date();
  pastDate.setFullYear(pastDate.getFullYear() - years);
  return {
    timestamp: pastDate.toISOString(),
    timestampUNIX: Math.floor(pastDate.getTime() / 1000),
  };
}

/**
 * A moment in the { timestamp, timestampUNIX } shape every date on a user doc wears.
 * @param {Date} [date] - The moment (defaults to now)
 */
function getStamp(date) {
  const at = date || new Date();
  return {
    timestamp: at.toISOString(),
    timestampUNIX: Math.floor(at.getTime() / 1000),
  };
}

/**
 * A moment N days back, for the recent history a persona carries (when its
 * subscription started, when it was last billed) at a resolution `getPastExpires`
 * (whole years) cannot express.
 * @param {number} days - How many days ago
 */
function getDaysAgo(days) {
  return getStamp(new Date(Date.now() - (days * 86400 * 1000)));
}

/**
 * A moment N hours back: a device's last check-in is measured in hours, not
 * days, since a session dated to the nearest day reads as stale on a list whose
 * whole subject is who is signed in RIGHT NOW.
 * @param {number} hours - How many hours ago
 */
function getHoursAgo(hours) {
  return getStamp(new Date(Date.now() - (hours * 3600 * 1000)));
}

module.exports = {
  CYCLE_DAYS,
  DEFAULT_TRIAL_DAYS,
  getCycleExpires,
  getTrialExpires,
  getPastExpires,
  getStamp,
  getDaysAgo,
  getHoursAgo,
};
