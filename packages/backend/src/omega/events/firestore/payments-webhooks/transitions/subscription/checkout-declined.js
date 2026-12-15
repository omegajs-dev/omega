/**
 * Transition: checkout-declined
 * Triggered when a checkout's payment is declined, from either entry state:
 *   - a FIRST checkout (basic/null → suspended)
 *   - a declined WIN-BACK by a fully cancelled subscriber (cancelled paid → suspended)
 *
 * Log-only on purpose: the user is at the checkout watching the decline, and the
 * payment-failed email is renewal dunning copy for someone with access to lose. No
 * analytics either: no money moved, and the resolver tracks payments, not attempts.
 */
export default async function ({ ctx, before, after, order, uid }) {
  ctx.log(`Transition [subscription/checkout-declined]: uid=${uid}, attemptedProduct=${after.product?.id}, previousProduct=${before?.product?.id || 'none'}, order=${order?.id || 'none'} (no email — the user is at checkout and sees the decline)`);
};
