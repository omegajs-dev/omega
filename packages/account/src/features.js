/**
 * features.js: the ONE reading of the features contract, shared by the backend's
 * `consume` gate and the browser's account page so they never disagree on a limit.
 *
 * The config's top-level `features` catalog defines a feature, and a `usage` block
 * makes it COUNTED; without one it is a perk. A product names only its value: the
 * MONTHLY limit on a counted feature, true/false/a string on a perk.
 * -1 means unlimited wherever it appears: a limit, a day share, a remaining count.
 *
 * Contract: docs/shared/config.md (the catalog), docs/backend/usage-rate-limiting.md.
 */

const { isPlainObject } = require('@omega.js/config/merge');

const { FREE_PLAN } = require('./subscription.js');

// Where a user's counters and overrides live on the account document.
const USAGE_KEY = 'usage';
// Beside the counters: the extra limits one account was given, no count of anything
const OVERRIDES_KEY = 'overrides';

// The numbers of a counter that start anew, and the period each one counts. `total` never does.
const COUNTED_PERIODS = { monthly: 'month', daily: 'day' };

/**
 * Is this catalog entry COUNTED? A `usage` block is what meters a feature;
 * everything else is a perk the plan either includes or does not.
 * @param {object} entry - a top-level `features` catalog entry
 * @returns {boolean}
 */
function isCountedFeature(entry) {
  return !!entry && isPlainObject(entry.usage);
}

/**
 * Is this feature paced by day? Pacing is the DEFAULT on every counted
 * feature; `usage: { pace: false }` opts out to a plain monthly counter.
 * @param {object} entry - a catalog entry
 * @returns {boolean}
 */
function isPacedFeature(entry) {
  return isCountedFeature(entry) && entry.usage.pace !== false;
}

/**
 * The document kinds a counted feature's counters mirror onto, declared in the
 * catalog rather than at the call site.
 * @param {object} entry - a catalog entry
 * @returns {string[]} the declared kinds, or []
 */
function featureMirrors(entry) {
  return isCountedFeature(entry) && Array.isArray(entry.usage.mirror) ? entry.usage.mirror : [];
}

/**
 * Days in the UTC month the given date falls in, the month the reset cron counts.
 * @param {Date} [date] - defaults to now
 * @returns {number}
 */
function daysInMonth(date) {
  const d = date || new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
}

/**
 * When a counter next resets: the reset cron runs at midnight UTC, clearing the
 * day counters every day and the month counters on the 1st.
 * @param {'day'|'month'} period - which counter
 * @param {Date} [now] - the moment to count from, defaults to now
 * @returns {Date} the next 00:00 UTC (day) or the 1st of next month 00:00 UTC (month)
 */
function nextReset(period, now = new Date()) {
  if (period === 'day') return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  if (period === 'month') return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  throw new Error(`nextReset: unknown period "${period}"; expected 'day' or 'month'`);
}

/**
 * When the period a moment lies in began: a count from before it is worth nothing.
 * @param {'day'|'month'} period - which counter
 * @param {Date} [now] - the moment asked about, defaults to now
 * @returns {Date} the last 00:00 UTC (day) or the 1st of this month 00:00 UTC (month)
 */
function periodStart(period, now = new Date()) {
  if (period === 'day') return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (period === 'month') return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  throw new Error(`periodStart: unknown period "${period}"; expected 'day' or 'month'`);
}

/**
 * A month limit's share of ONE day: ceil(limit / days in this month), so a
 * quota of 100 in a 31-day month allows 4 a day and never 100 on the 1st.
 * Unlimited stays unlimited; nothing stays nothing.
 * @param {number} limit - the effective MONTHLY limit (-1 unlimited)
 * @param {Date} [date] - the day being paced, defaults to now
 * @returns {number} the day's share (-1 unlimited)
 */
function dayShare(limit, date) {
  if (!Number.isFinite(limit) || limit === 0) return 0;
  if (limit < 0) return -1;
  return Math.ceil(limit / daysInMonth(date));
}

/**
 * The per-user override for a feature, when the account carries one. Written
 * by admins only (the user doc's `usage` key is a framework field the security
 * rules deny a client), and it WINS over the plan's number — extra credits
 * granted to one account, not a second pricing tier.
 * @param {object} account - the user document
 * @param {string} id - feature id
 * @returns {number|null} the override, or null when there is none
 */
function featureOverride(account, id) {
  const value = account && account[USAGE_KEY] && account[USAGE_KEY][OVERRIDES_KEY]
    ? account[USAGE_KEY][OVERRIDES_KEY][id]
    : undefined;

  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * What a product promises for one feature: its raw value from the product's
 * `features` map. A product that never names the feature promises nothing.
 * @param {object} product - a `payment.products` entry
 * @param {string} id - feature id
 * @returns {*} the value, or undefined
 */
function productFeatureValue(product, id) {
  const values = product && product.features;
  return isPlainObject(values) ? values[id] : undefined;
}

/**
 * Was a counter's last use in the day or the month a moment lies in?
 * @param {object} counters - `usage.<id>` as stored, or undefined
 * @param {'day'|'month'} period - which one
 * @param {Date} [now] - the moment asked about, defaults to now
 * @returns {boolean} false for a counter with no date
 */
function isOfPeriod(counters, period, now) {
  return counters?.last?.timestampUNIX * 1000 >= periodStart(period, now).getTime();
}

/**
 * Which numbers of a stored counter are left over from a period that is over, by the
 * date of its last use. A counter with no date has none: nobody can tell of when it is.
 * @param {object} counters - `usage.<id>` as stored, or undefined
 * @param {Date} [now] - the moment asked about, defaults to now
 * @returns {string[]} of 'monthly' and 'daily', those that are not 0 and count for nothing now
 */
function leftovers(counters, now = new Date()) {
  // The schema's empty date is 0
  if (!counters?.last?.timestampUNIX) return [];

  // Below 0 too: a use given back after midnight leaves -1
  return Object.keys(COUNTED_PERIODS).filter((key) => counters[key] && !isOfPeriod(counters, COUNTED_PERIODS[key], now));
}

/**
 * A stored counter as it counts at a moment: itself, or a copy with each leftover at 0.
 * @param {object} counters - `usage.<id>` as stored, or undefined
 * @param {Date} [now] - the moment asked about, defaults to now
 * @returns {object} the counter
 */
function currentCounters(counters, now) {
  const old = leftovers(counters, now);

  return old.length ? { ...counters, ...Object.fromEntries(old.map((key) => [key, 0])) } : counters;
}

/**
 * The counters a user carries for one feature. The stored shape is
 * `usage.<id>.{ monthly, daily, total, last }`: monthly and daily are the two the gate
 * reads, each 0 once the period of the last use is over, and total never resets.
 * @param {object} account - the user document
 * @param {string} id - feature id
 * @param {Date} [now] - the moment asked about, defaults to now
 * @returns {{ monthly: number, daily: number, total: number }}
 */
function featureCounters(account, id, now) {
  const counters = currentCounters(account && account[USAGE_KEY] && account[USAGE_KEY][id], now) || {};
  const read = (key) => (typeof counters[key] === 'number' && Number.isFinite(counters[key]) ? counters[key] : 0);

  return { monthly: read('monthly'), daily: read('daily'), total: read('total') };
}

/**
 * An account's whole `usage` as it counts at a moment, for whoever shows the numbers. The
 * overrides are limits with no date of a last use, so they stand as they are.
 * @param {object} account - the user document
 * @param {Date} [now] - the moment asked about, defaults to now
 * @returns {object} feature id → counters, and the overrides; {} for an account with none
 */
function currentUsage(account, now) {
  const usage = (account && account[USAGE_KEY]) || {};

  return Object.fromEntries(Object.entries(usage).map(([id, counters]) => [id, currentCounters(counters, now)]));
}

/**
 * How many of a limit are left, given what is used. Unlimited stays unlimited.
 * @param {number} limit - the limit (-1 unlimited)
 * @param {number} used - the counter
 * @returns {number} what remains (-1 unlimited), never below zero
 */
function remaining(limit, used) {
  if (limit < 0) return -1;
  return Math.max(0, limit - used);
}

/**
 * The product whose numbers apply to a plan: the one of that id, else the free one, so a
 * plan the config does not sell gives what the free one gives.
 * @param {string} [id] - the plan's id
 * @param {object} options
 * @param {object[]} [options.products] - the config's `payment.products`
 * @returns {object} the product, or {} where the config has neither
 */
function resolveProduct(id, { products }) {
  const sold = products || [];

  return sold.find((product) => product.id === id)
    || sold.find((product) => product.id === FREE_PLAN.id)
    || {};
}

/**
 * Resolve ONE feature against a catalog, a product and an account: everything
 * a gate or an account page needs to speak about it in one object.
 * @param {string} id - feature id
 * @param {object} options
 * @param {object} [options.catalog] - the top-level `features` catalog
 * @param {object} [options.product] - the account's resolved product
 * @param {object} [options.account] - the user document (counters + overrides)
 * @param {Date} [options.now] - the moment counted and paced at, defaults to now
 * @returns {object} the catalog facts, the effective limit and what is used and left
 */
function resolveFeature(id, options) {
  options = options || {};

  const entry = (options.catalog || {})[id] || null;
  const counted = isCountedFeature(entry);
  const value = productFeatureValue(options.product, id);
  const counters = featureCounters(options.account, id, options.now);
  const override = featureOverride(options.account, id);

  const planLimit = counted && typeof value === 'number' ? value : 0;
  const limit = counted && override !== null ? override : planLimit;
  const paced = isPacedFeature(entry);
  const dayLimit = paced ? dayShare(limit, options.now) : -1;

  return {
    id: id,
    name: (entry && entry.name) || id,
    icon: (entry && entry.icon) || null,
    definition: (entry && entry.definition) || null,
    counted: counted,
    paced: paced,
    mirror: featureMirrors(entry),
    value: counted ? limit : value,
    limit: limit,
    planLimit: planLimit,
    override: override,
    used: counters.monthly,
    left: remaining(limit, counters.monthly),
    total: counters.total,
    day: {
      limit: dayLimit,
      used: counters.daily,
      left: remaining(dayLimit, counters.daily),
    },
  };
}

/**
 * Resolve every feature the catalog defines, in CATALOG order — the row order
 * every surface renders (pricing rows, account cards).
 * @param {object} options - same options as resolveFeature
 * @returns {object[]} one resolved feature per catalog entry
 */
function resolveFeatures(options) {
  options = options || {};

  return Object.keys(options.catalog || {}).map((id) => resolveFeature(id, options));
}

module.exports = {
  OVERRIDES_KEY,
  isCountedFeature,
  isPacedFeature,
  featureMirrors,
  featureOverride,
  featureCounters,
  currentUsage,
  leftovers,
  isOfPeriod,
  productFeatureValue,
  daysInMonth,
  dayShare,
  nextReset,
  periodStart,
  resolveProduct,
  resolveFeature,
  resolveFeatures,
};
