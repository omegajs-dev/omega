/**
 * PayPal winback provider: DELIBERATELY EMPTY.
 *
 * PayPal has no coupon or discount object: a subscriber pays the PLAN's price. Revising
 * them onto a cheaper plan would leave them there, and re-pricing the plan would move
 * every subscriber on it, so neither is the one-cycle offer.
 *
 * The absent export IS the declaration the capability gate in ../post.js reads. The
 * file still has to EXIST, or the route would answer "Unknown provider"
 * (docs/backend/payment-system.md § Capability gating).
 */
module.exports = {};
