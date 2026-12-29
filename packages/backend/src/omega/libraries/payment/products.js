/**
 * Which config product a payment resource names and what was charged for it, for every
 * provider library.
 *
 * A resource whose product matches no config.payment.products entry is our own broken
 * invariant: the checkout stamps the product on everything it creates. So it fails
 * where it is read, permanently, and is never turned into another product
 * (docs/backend/payment-system.md § Product Resolution).
 */
const { brandCurrency, moneyOf } = require('./money.js');

/**
 * The one shape every provider's product match returns
 *
 * @param {object} product - A config.payment.products entry
 * @returns {{ id: string, name: string }}
 */
function toProduct(product) {
  return { id: product.id, name: product.name || product.id };
}

/**
 * The failure of a resource whose product cannot be matched. `permanent` dead-letters
 * the webhook on its first attempt, since no retry can make the config hold it.
 *
 * @param {object} options
 * @param {string} options.provider - Provider name (e.g. 'stripe')
 * @param {string} options.resourceType - What was read (e.g. 'subscription')
 * @param {string} options.resourceId - The resource's own id
 * @param {string|null} [options.named] - The product id the resource names, if any
 * @returns {Error} The error to throw, carrying `permanent` and `unresolvedProduct`
 */
function unresolvedProduct({ provider, resourceType, resourceId, named }) {
  const failure = new Error(`UNRESOLVED PRODUCT: ${provider} ${resourceType} ${resourceId} names ${named || 'no product'}, which matches no config.payment.products entry`);

  failure.permanent = true;
  failure.unresolvedProduct = true;

  return failure;
}

/**
 * The config product a resource names by our own product id (a one-time purchase's
 * metadata), or the unresolved-product failure
 *
 * @param {string|null} productId - The product id the resource names
 * @param {object} config - The backend config
 * @param {object} resource - { provider, resourceType, resourceId }, for the failure's message
 * @returns {{ id: string, name: string }}
 */
function productById(productId, config, { provider, resourceType, resourceId }) {
  const product = productId
    ? config.payment?.products?.find((p) => p.id === productId)
    : null;

  if (!product) {
    throw unresolvedProduct({ provider, resourceType, resourceId, named: productId });
  }

  return toProduct(product);
}

/**
 * What the config says a product costs at a frequency
 *
 * @param {string} productId - Product ID (e.g., 'premium')
 * @param {string} frequency - 'monthly', 'annually', or 'once'
 * @param {object} config - App config
 * @returns {number} A whole number in the currency's smallest unit (e.g., 499), or 0
 */
function resolveUnitAmount(productId, frequency, config) {
  const product = config.payment?.products?.find((p) => p.id === productId);

  return product?.unitAmount?.[frequency] || 0;
}

// Whether a record says what was charged: it takes the amount and its currency
const namesCharge = (charged) => Number.isInteger(charged?.unitAmount) && !!charged.currency;

/**
 * What was charged: the record's own amount and currency when it names both, else the
 * config's of today. The two are never mixed, so no amount gets another's currency.
 *
 * @param {object|null} charged - `{ unitAmount, currency }` as the record names them: the
 *   payment service's of a plan, the checkout's intent of a thing bought once
 * @param {object} options
 * @param {string} options.productId - Product ID (e.g., 'premium')
 * @param {string} options.frequency - 'monthly', 'annually', or 'once'
 * @param {object} options.config - App config
 * @returns {{ unitAmount: number, currency: string }} The currency in capital letters
 */
function resolveCharge(charged, { productId, frequency, config }) {
  if (namesCharge(charged)) {
    return { unitAmount: charged.unitAmount, currency: charged.currency.toUpperCase() };
  }

  return { unitAmount: resolveUnitAmount(productId, frequency, config), currency: brandCurrency(config) };
}

/**
 * resolveCharge() of a subscription, whose record should always say it: one that names no
 * single amount (a price in tiers made by hand) is one warning line.
 *
 * @param {object|null} charged - `{ unitAmount, currency }` as the payment service names them
 * @param {object} options - resolveCharge()'s own, and:
 * @param {string} options.provider - Provider name (e.g. 'stripe')
 * @param {string} options.resourceId - The subscription's id at the provider
 * @param {object} [options.ctx] - The run's Context (default: the console)
 * @returns {{ unitAmount: number, currency: string }}
 */
function resolveSubscriptionCharge(charged, { provider, resourceId, ctx, ...options }) {
  const charge = resolveCharge(charged, options);

  if (!namesCharge(charged)) {
    const message = `${provider} subscription ${resourceId} names no single amount, so its record takes the config's: ${moneyOf(charge)} for ${options.productId}/${options.frequency}`;

    if (ctx) {
      ctx.warn(message);
    } else {
      console.warn(`[@omega.js/backend:payment:products] ${message}`);
    }
  }

  return charge;
}

module.exports = { toProduct, productById, unresolvedProduct, resolveUnitAmount, resolveCharge, resolveSubscriptionCharge };
