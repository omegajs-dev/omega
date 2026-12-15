/**
 * PayPal uncancel provider: DELIBERATELY EMPTY.
 *
 * A cancelled PayPal subscription is terminal: `/activate` works on a SUSPENDED one
 * only. A subscriber we show as "pending cancellation" is already cancelled there.
 *
 * The absent export IS the declaration the capability gate in ../post.js reads. The
 * file still has to EXIST, or the route would answer "Unknown provider"
 * (docs/backend/payment-system.md § Capability gating).
 */
module.exports = {};
