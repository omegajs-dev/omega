/**
 * Stripe intent provider
 * Creates Stripe Checkout Sessions for subscription and one-time purchases
 */
const { instanceEnv } = require('../../../../libraries/env.js');
const { brandCurrency } = require('../../../../libraries/payment/money.js');
const StripeLib = require('../../../../libraries/payment/providers/stripe.js');

module.exports = {
  /**
   * Create a Stripe Checkout Session
   *
   * @param {object} options - Also the user's `uid`, our `orderId`, the validated `discount` and the request's `ctx`
   * @param {object} options.product - Full product object from config
   * @param {string} options.productId - Product ID from config (e.g., 'premium')
   * @param {string} options.frequency - 'monthly' or 'annually' (subscriptions only)
   * @param {boolean} options.trial - Whether to include a trial period (subscriptions only)
   * @param {string} options.confirmationUrl - Success redirect URL
   * @param {string} options.cancelUrl - Cancel redirect URL
   * @returns {object} { id, url, raw }
   */
  async createIntent({ uid, orderId, product, productId, frequency, trial, discount, confirmationUrl, cancelUrl, ctx }) {
    // Initialize Stripe SDK
    const env = instanceEnv(ctx.omega);
    const stripe = StripeLib.init({ env });

    const productType = product.type;

    // Resolve the Stripe price ID at runtime (fetches active prices from Stripe product)
    const priceId = await StripeLib.resolvePriceId(product, productType, frequency, { currency: brandCurrency(ctx.omega?.config), env });

    // Resolve or create Stripe customer (keyed by uid in metadata)
    const email = ctx?.user?.auth?.email || null;
    const customer = await StripeLib.resolveCustomer(uid, email, ctx);

    // Resolve Stripe coupon if discount is present
    let stripeCouponId = null;
    if (discount) {
      stripeCouponId = await StripeLib.resolveCoupon(discount, ctx);
    }

    ctx.log(`Stripe checkout: type=${productType}, priceId=${priceId}, uid=${uid}, customerId=${customer.id}, trial=${trial}, trialDays=${product.trial?.days || 'none'}, discount=${discount?.code || 'none'}`);

    // Build session params based on product type
    let sessionParams;

    if (productType === 'subscription') {
      sessionParams = buildSubscriptionSession({ priceId, customer, uid, orderId, productId, frequency, trial, product, stripeCouponId, confirmationUrl, cancelUrl });
    } else {
      sessionParams = buildOneTimeSession({ priceId, customer, uid, orderId, productId, product, stripeCouponId, confirmationUrl, cancelUrl });
    }

    // Create the checkout session
    const session = await stripe.checkout.sessions.create(sessionParams);

    ctx.log(`Stripe session created: sessionId=${session.id}, mode=${sessionParams.mode}`);

    return {
      id: session.id,
      url: session.url,
      raw: session,
    };
  },
};

/**
 * Build Stripe Checkout Session params for a subscription
 */
function buildSubscriptionSession({ priceId, customer, uid, orderId, productId, frequency, trial, product, stripeCouponId, confirmationUrl, cancelUrl }) {
  const sessionParams = {
    mode: 'subscription',
    customer: customer.id,
    line_items: [{
      price: priceId,
      quantity: 1,
    }],
    subscription_data: {
      metadata: {
        uid: uid,
        orderId: orderId,
      },
    },
    success_url: confirmationUrl,
    cancel_url: cancelUrl,
    metadata: {
      uid: uid,
      orderId: orderId,
      productId: productId,
      frequency: frequency,
    },
  };

  // Add trial period if requested
  if (trial && product.trial?.days) {
    sessionParams.subscription_data.trial_period_days = product.trial.days;
  }

  // Apply discount coupon (first payment only)
  if (stripeCouponId) {
    sessionParams.discounts = [{ coupon: stripeCouponId }];
  }

  return sessionParams;
}

/**
 * Build Stripe Checkout Session params for a one-time payment
 */
function buildOneTimeSession({ priceId, customer, uid, orderId, productId, stripeCouponId, confirmationUrl, cancelUrl }) {
  const sessionParams = {
    mode: 'payment',
    customer: customer.id,
    line_items: [{
      price: priceId,
      quantity: 1,
    }],
    // The charge Stripe creates behind the session inherits THIS metadata, not the
    // session's — without the product on it, the charge a refund arrives as cannot
    // say what was bought
    payment_intent_data: {
      metadata: {
        uid: uid,
        orderId: orderId,
        productId: productId,
      },
    },
    success_url: confirmationUrl,
    cancel_url: cancelUrl,
    metadata: {
      uid: uid,
      orderId: orderId,
      productId: productId,
    },
  };

  // Apply discount coupon
  if (stripeCouponId) {
    sessionParams.discounts = [{ coupon: stripeCouponId }];
  }

  return sessionParams;
}


