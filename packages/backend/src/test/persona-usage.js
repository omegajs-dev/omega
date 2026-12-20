/**
 * The usage persona's spread: one usage state per counted feature the brand's
 * own catalog defines, resolved at seed time against the plan it holds.
 */

const { isCountedFeature, isPacedFeature, dayShare } = require('@omega.js/account/features');
const { stamp } = require('@omega.js/client/modules/stamp.js');

// The marker the usage persona carries instead of hand-typed counters: only the
// SEED knows the brand's feature catalog and the persona's resolved plan, so the
// spread is resolved there.
const USAGE_SPREAD = '$usageSpread';

// The five states the usage persona exists to show, in the order the account
// page draws them. Each is a function of that feature's own monthly limit, so
// the seed reads right on any brand's numbers.
const USAGE_SPREAD_STATES = [
  { name: 'untouched', monthly: () => 0, daily: () => 0 },
  { name: 'half spent', monthly: (limit) => Math.floor(limit / 2), daily: () => 0 },
  // The day's share is gone while the month still has room: the refusal that
  // says "try again tomorrow"
  { name: 'day cap hit', monthly: (limit) => Math.floor(limit / 4), daily: (limit, dayShare) => dayShare },
  // The month is gone: the refusal that says "upgrade"
  { name: 'month cap hit', monthly: (limit) => limit, daily: () => 0 },
  // Admin-granted credits on top of the plan: the month is spent, and the
  // account still has room because of them
  { name: 'override credits', monthly: (limit) => limit, daily: () => 0, override: (limit) => limit * 2 },
];

/**
 * Expand the usage persona's spread against the brand's own feature catalog and
 * the plan it resolved to: one state per COUNTED feature, in catalog order, so
 * every bar on the account page tells a different story and each tells one.
 *
 * A brand whose catalog names fewer counted features simply seeds fewer states,
 * never a counter for a feature nothing defines.
 *
 * @param {object} subscription - The persona's RESOLVED subscription block
 * @param {object} [config] - @omega.js/backend config
 * @returns {object} A `usage` block: counters per feature, plus `overrides`
 */
function resolveSeededUsage(subscription, config) {
  const catalog = config?.features || {};
  const productId = subscription?.product?.id;
  const product = (config?.payment?.products || []).find((p) => p.id === productId) || {};
  const values = product.features || {};

  const counted = Object.keys(catalog).filter((id) => isCountedFeature(catalog[id]));
  const usage = { overrides: {} };

  counted.forEach((id, index) => {
    const state = USAGE_SPREAD_STATES[index % USAGE_SPREAD_STATES.length];
    const limit = typeof values[id] === 'number' && values[id] > 0 ? values[id] : 0;

    // Unlimited (or unpriced) has no bar worth previewing: a state built from
    // a limit that does not exist would be fiction
    if (!limit) {
      return;
    }

    const override = state.override ? state.override(limit) : null;
    const effective = override === null ? limit : override;
    const share = isPacedFeature(catalog[id]) ? dayShare(effective) : 0;

    usage[id] = {
      monthly: state.monthly(limit),
      daily: state.daily(limit, share),
      total: state.monthly(limit) * 3,
      last: stamp(),
    };

    if (override !== null) {
      usage.overrides[id] = override;
    }
  });

  return usage;
}

module.exports = {
  USAGE_SPREAD,
  resolveSeededUsage,
};
