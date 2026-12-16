/**
 * Which config product a payment resource names, for every provider library.
 *
 * A resource whose product matches no config.payment.products entry is our own broken
 * invariant: the checkout stamps the product on everything it creates. So it fails
 * where it is read, permanently, and is never turned into another product
 * (docs/backend/payment-system.md § Product Resolution).
 */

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
 * Resolve the display price for a product/frequency from config
 *
 * @param {string} productId - Product ID (e.g., 'premium')
 * @param {string} frequency - 'monthly', 'annually', or 'once'
 * @param {object} config - App config
 * @returns {number} Price amount (e.g., 4.99) or 0
 */
function resolvePrice(productId, frequency, config) {
  const product = config.payment?.products?.find(p => p.id === productId);

  if (!product || !product.prices) {
    return 0;
  }

  return product.prices[frequency] || 0;
}

module.exports = { toProduct, productById, unresolvedProduct, resolvePrice };
