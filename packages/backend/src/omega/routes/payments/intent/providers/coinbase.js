/**
 * Coinbase Commerce intent provider
 * Creates a hosted CHARGE and hands back the page the buyer pays it on
 *
 * ONE-TIME ONLY:
 * a Coinbase Commerce charge is a single payment at a single price. There is no
 * subscription, plan or billing agreement in this API, so a subscription product
 * is refused here rather than half-sold — the checkout hides the crypto button
 * on a plan for the same reason.
 */
const { toDecimal, moneyText } = require('@omega.js/config/amounts');
const { instanceEnv } = require('../../../../libraries/env.js');
const { chargeableAmount } = require('../../../../libraries/payment/discount-codes.js');
const { brandCurrency } = require('../../../../libraries/payment/money.js');
const CoinbaseLib = require('../../../../libraries/payment/providers/coinbase.js');

module.exports = {
  /**
   * Create a Coinbase Commerce payment intent (a hosted charge)
   *
   * @param {object} options - Also the user's `uid` and our `orderId`
   * @param {object} options.product - Full product object from config
   * @param {string} options.productId - Product ID from config (e.g., 'launch-kit')
   * @param {object} options.discount - Validated discount result, or null
   * @param {string} options.confirmationUrl - Success redirect URL
   * @param {string} options.cancelUrl - Cancel redirect URL
   * @param {object} options.ctx - Assistant instance for logging
   * @returns {object} { id, url, raw }
   */
  async createIntent({ uid, orderId, product, productId, discount, confirmationUrl, cancelUrl, ctx }) {
    const productType = product.type;

    if (productType !== 'one-time') {
      throw new Error(`Coinbase Commerce cannot sell ${product.id}: a crypto charge is a one-time payment and this product is a ${productType}`);
    }

    if (product.archived) {
      throw new Error(`Product ${product.id} is archived`);
    }

    const listPrice = product.unitAmount?.once;

    if (!listPrice) {
      throw new Error(`No one-time price configured for ${product.id}`);
    }

    // Coinbase has no coupon object, so a validated coupon has to come off the price
    // here, or the buyer pays in full while the confirmation page quotes the discounted
    // amount. A code that covers the whole price is refused: no $0.00 charge exists.
    const currency = brandCurrency(ctx.omega?.config);
    const unitAmount = chargeableAmount(listPrice, discount, { provider: 'coinbase', currency });

    const brandName = ctx.omega?.config?.brand?.name || product.name || productId;

    const chargeParams = {
      name: product.name || productId,
      description: product.description || brandName,
      pricing_type: 'fixed_price',
      local_price: {
        amount: toDecimal(unitAmount, currency),
        currency: currency,
      },
      // Coinbase Commerce metadata is a flat string map, and it is the ONLY place
      // this purchase's identifiers live — the webhook pipeline reads uid and
      // orderId back off the charge it looks up
      metadata: CoinbaseLib.buildMetadata(uid, orderId, productId),
      redirect_url: confirmationUrl,
      cancel_url: cancelUrl,
    };

    const result = await CoinbaseLib.request('/charges', {
      env: instanceEnv(ctx.omega),
      method: 'POST',
      body: chargeParams,
    });

    const charge = result.data || result;

    if (!charge.hosted_url) {
      throw new Error('Coinbase Commerce charge created but no hosted_url returned');
    }

    ctx.log(`Coinbase charge created: id=${charge.id}, code=${charge.code}, amount=${moneyText(unitAmount, currency)}`);

    return {
      id: charge.id,
      url: charge.hosted_url,
      raw: charge,
    };
  },
};
