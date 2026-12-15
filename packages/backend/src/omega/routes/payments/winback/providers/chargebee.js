/**
 * Chargebee winback provider: DELIBERATELY EMPTY.
 *
 * Chargebee has coupons, but putting one on a LIVE subscription here means
 * `update_for_items`, which REPLACES the subscription's items: a re-pricing risk taken
 * for a discount.
 *
 * The absent export IS the declaration the capability gate in ../post.js reads. The
 * file still has to EXIST, or the route would answer "Unknown provider"
 * (docs/backend/payment-system.md § Capability gating).
 */
module.exports = {};
