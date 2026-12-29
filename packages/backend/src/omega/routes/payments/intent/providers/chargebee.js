/**
 * Chargebee intent provider
 * Creates Chargebee Hosted Page sessions for subscription and one-time purchases
 */
const { chargebeeItemPriceId } = require('@omega.js/config');
const { moneyText } = require('@omega.js/config/amounts');
const { instanceEnv } = require('../../../../libraries/env.js');
const { couponIdOf } = require('../../../../libraries/payment/discount-codes.js');
const { brandCurrency } = require('../../../../libraries/payment/money.js');
const isAlreadyGone = require('../../../../libraries/payment/provider-errors.js');
const ChargebeeLib = require('../../../../libraries/payment/providers/chargebee.js');

module.exports = {
  /**
   * Create a Chargebee Hosted Page checkout session
   *
   * @param {object} options - Also the user's `uid`, our `orderId` and the request's `ctx`
   * @param {object} options.product - Full product object from config
   * @param {string} options.productId - Product ID from config (e.g., 'premium')
   * @param {string} options.frequency - 'monthly' or 'annually' (subscriptions only)
   * @param {boolean} options.trial - Whether to include a trial period
   * @param {string} options.confirmationUrl - Success redirect URL
   * @param {string} options.cancelUrl - Cancel redirect URL
   * @returns {object} { id, url, raw }
   */
  async createIntent({ uid, orderId, product, productId, frequency, trial, discount, confirmationUrl, cancelUrl, ctx }) {
    const productType = product.type;
    const metaData = ChargebeeLib.buildMetaData(uid, orderId, productType === 'one-time' ? productId : undefined);

    // Resolve Chargebee coupon if discount is present
    let chargebeeCouponId = null;
    if (discount) {
      chargebeeCouponId = await resolveChargebeeCoupon(discount, ctx);
    }

    let hostedPage;

    if (productType === 'subscription') {
      hostedPage = await createSubscriptionCheckout({ uid, orderId, product, productId, frequency, trial, metaData, chargebeeCouponId, confirmationUrl, cancelUrl, ctx });
    } else {
      hostedPage = await createOneTimeCheckout({ uid, orderId, product, productId, metaData, chargebeeCouponId, confirmationUrl, cancelUrl, ctx });
    }

    ctx.log(`Chargebee hosted page created: id=${hostedPage.id}, type=${productType}`);

    return {
      id: hostedPage.id,
      url: hostedPage.url,
      raw: hostedPage,
    };
  },
};

/**
 * Create a Chargebee Hosted Page for a new subscription
 */
async function createSubscriptionCheckout({ uid, orderId, product, productId, frequency, trial, metaData, chargebeeCouponId, confirmationUrl, cancelUrl, ctx }) {
  const chargebeeItemId = product.chargebee?.itemId;

  if (!chargebeeItemId) {
    throw new Error(`No Chargebee item ID configured for product ${productId}`);
  }

  const itemPriceId = chargebeeItemPriceId(chargebeeItemId, frequency, brandCurrency(ctx.omega?.config));

  // NOTE: subscription[meta_data] is NOT supported by Chargebee's hosted page checkout.
  // We use pass_thru_content to carry our UID/orderId through the checkout flow,
  // then backfill meta_data on the subscription after the webhook resolves the UID.
  const params = {
    subscription_items: {
      item_price_id: [itemPriceId],
      quantity: [1],
    },
    redirect_url: confirmationUrl,
    cancel_url: cancelUrl,
    pass_thru_content: metaData,
  };

  // Handle trial: if trial requested but product has no trial config in Chargebee,
  // set trial_end explicitly. Otherwise let the item price's trial config handle it.
  if (trial === false && product.trial?.days) {
    // Explicitly skip trial by setting trial_end to 0
    params.subscription = { trial_end: 0 };
  }

  // Apply discount coupon (first payment only)
  if (chargebeeCouponId) {
    params.coupon_ids = [chargebeeCouponId];
  }

  ctx.log(`Chargebee subscription checkout: itemPriceId=${itemPriceId}, uid=${uid}, trial=${trial}, coupon=${chargebeeCouponId || 'none'}`);

  const result = await ChargebeeLib.request('/hosted_pages/checkout_new_for_items', {
    env: instanceEnv(ctx.omega),
    method: 'POST',
    body: params,
  });

  return result.hosted_page;
}

/**
 * Create a Chargebee Hosted Page for a one-time charge
 */
async function createOneTimeCheckout({ uid, orderId, product, productId, metaData, chargebeeCouponId, confirmationUrl, cancelUrl, ctx }) {
  const unitAmount = product.unitAmount?.once;
  const currency = brandCurrency(ctx.omega?.config);

  if (!unitAmount) {
    throw new Error(`No one-time price configured for product ${productId}`);
  }

  const params = {
    // A site that sells in several currencies refuses a charge that names none
    currency_code: currency,
    charges: {
      amount: [unitAmount],
      description: [product.name || productId],
    },
    redirect_url: confirmationUrl,
    cancel_url: cancelUrl,
    pass_thru_content: metaData,
  };

  // Apply discount coupon
  if (chargebeeCouponId) {
    params.coupon_ids = [chargebeeCouponId];
  }

  ctx.log(`Chargebee one-time checkout: amount=${moneyText(unitAmount, currency)}, productId=${productId}, uid=${uid}, coupon=${chargebeeCouponId || 'none'}`);

  const result = await ChargebeeLib.request('/hosted_pages/checkout_one_time_for_items', {
    env: instanceEnv(ctx.omega),
    method: 'POST',
    body: params,
  });

  return result.hosted_page;
}

/**
 * Resolve or create a Chargebee coupon for a discount code
 */
async function resolveChargebeeCoupon(discount, ctx) {
  const env = instanceEnv(ctx.omega);
  const isFlat = discount.unitAmount > 0;
  const currency = brandCurrency(ctx.omega?.config);
  const couponId = couponIdOf(discount, currency);

  try {
    // Check if coupon already exists
    await ChargebeeLib.request(`/coupons/${couponId}`, { env, method: 'GET' });
    ctx.log(`Chargebee coupon exists: ${couponId}`);
    return couponId;
  } catch (e) {
    if (!isAlreadyGone(e)) {
      throw e;
    }
  }

  // Create the coupon
  await ChargebeeLib.request('/coupons', {
    env,
    method: 'POST',
    body: {
      id: couponId,
      duration_type: 'one_time',
      apply_on: 'invoice_amount',
      ...(isFlat
        ? {
          name: `${discount.code} (${moneyText(discount.unitAmount, currency)} off first payment)`,
          discount_type: 'fixed_amount',
          discount_amount: discount.unitAmount,
          currency_code: currency,
        }
        : {
          name: `${discount.code} (${discount.percent}% off first payment)`,
          discount_type: 'percentage',
          discount_percentage: discount.percent,
        }),
    },
  });

  ctx.log(`Chargebee coupon created: ${couponId}`);
  return couponId;
}
