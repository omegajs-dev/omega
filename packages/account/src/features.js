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

// Where a user's counters and overrides live on the account document.
const USAGE_KEY = 'usage';
const OVERRIDES_KEY = 'overrides';

/**
 * Is this catalog entry COUNTED? A `usage` block is what meters a feature;
 * everything else is a perk the plan either includes or does not.
 * @param {object} entry - a top-level `features` catalog entry
 * @returns {boolean}
 */
function isCountedFeature(entry) {
  return !!(entry && typeof entry === 'object' && entry.usage && typeof entry.usage === 'object' && !Array.isArray(entry.usage));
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
  return values && typeof values === 'object' && !Array.isArray(values) ? values[id] : undefined;
}

/**
 * The counters a user carries for one feature. The stored shape is
 * `usage.<id>.{ monthly, daily, total, last }` — monthly and daily are the two
 * the gate reads, total never resets, last records when it moved.
 * @param {object} account - the user document
 * @param {string} id - feature id
 * @returns {{ monthly: number, daily: number, total: number }}
 */
function featureCounters(account, id) {
  const stored = (account && account[USAGE_KEY] && account[USAGE_KEY][id]) || {};
  const read = (key) => (typeof stored[key] === 'number' && Number.isFinite(stored[key]) ? stored[key] : 0);

  return { monthly: read('monthly'), daily: read('daily'), total: read('total') };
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
 * Resolve ONE feature against a catalog, a product and an account: everything
 * a gate or an account page needs to speak about it in one object.
 * @param {string} id - feature id
 * @param {object} options
 * @param {object} [options.catalog] - the top-level `features` catalog
 * @param {object} [options.product] - the account's resolved product
 * @param {object} [options.account] - the user document (counters + overrides)
 * @param {Date} [options.now] - the day being paced, defaults to now
 * @returns {object} the catalog facts, the effective limit and what is used and left
 */
function resolveFeature(id, options) {
  options = options || {};

  const entry = (options.catalog || {})[id] || null;
  const counted = isCountedFeature(entry);
  const value = productFeatureValue(options.product, id);
  const counters = featureCounters(options.account, id);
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
  isCountedFeature,
  isPacedFeature,
  featureMirrors,
  featureOverride,
  featureCounters,
  productFeatureValue,
  daysInMonth,
  dayShare,
  nextReset,
  resolveFeature,
  resolveFeatures,
};
