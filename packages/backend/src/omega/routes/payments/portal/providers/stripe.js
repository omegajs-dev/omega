/**
 * Stripe portal provider
 * Creates a Stripe Billing Portal session with cancellation disabled.
 * The portal config is lazily created and cached per cold start.
 */
const { instanceEnv } = require('../../../../libraries/env.js');
const StripeLib = require('../../../../libraries/payment/providers/stripe.js');

// The portal configuration ID of each Stripe client (no cancellation allowed)
const portalConfigIds = new WeakMap();

module.exports = {
  /**
   * Create a Stripe Billing Portal session
   *
   * @param {object} options
   * @param {string} options.uid - User's UID
   * @param {string} options.email - User's email (for customer resolution)
   * @param {string|null} options.returnUrl - URL to return to after portal session
   * @param {object} options.ctx - Assistant instance for logging
   * @returns {object} { url }
   */
  async createPortalSession({ uid, email, returnUrl, ctx }) {
    const stripe = StripeLib.init({ env: instanceEnv(ctx.omega) });

    // Resolve the Stripe customer for this user
    const customer = await StripeLib.resolveCustomer(uid, email, ctx);

    // Lazily create and cache a portal configuration with cancellation disabled
    if (!portalConfigIds.has(stripe)) {
      const config = await stripe.billingPortal.configurations.create({
        business_profile: {
          headline: 'Manage your subscription',
        },
        features: {
          subscription_cancel: { enabled: false },
          subscription_update: { enabled: false },
          payment_method_update: { enabled: true },
          invoice_history: { enabled: true },
        },
      });

      portalConfigIds.set(stripe, config.id);
      ctx.log(`Created Stripe portal config: ${config.id}`);
    }

    // Build session params
    const sessionParams = {
      customer: customer.id,
      configuration: portalConfigIds.get(stripe),
    };

    if (returnUrl) {
      sessionParams.return_url = returnUrl;
    }

    const session = await stripe.billingPortal.sessions.create(sessionParams);

    // Never its link: whoever holds it is let in
    ctx.log(`Stripe portal session created: uid=${uid}, customerId=${customer.id}`);

    return { url: session.url };
  },
};
