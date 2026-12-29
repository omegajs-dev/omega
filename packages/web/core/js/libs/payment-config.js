/**
 * Payment Config Library
 *
 * Reads payment configuration (products, providers, prices, feature values)
 * from omega.config.payment, and the FEATURES CATALOG from omega.config.features
 * — both populated by the build. This eliminates the need to fetch
 * /omega/brand at runtime.
 *
 * A feature is DEFINED once, in the catalog (name, icon, definition, and a
 * `usage` block on the metered ones); a product names only its VALUE.
 */

import omega from '@omega.js/web/runtime';
import { isCountedFeature } from '@omega.js/client/modules/features.js';
import { moneyText } from '@omega.js/client/modules/price-text.js';

// Get the full payment config object
export function getPaymentConfig() {
  return omega.config?.payment || {};
}

// Get payment providers
export function getProviders() {
  return getPaymentConfig().providers || {};
}

// The provider capability table the build bakes beside the providers: which
// product types each provider sells and whether it takes a $0 charge. A payment
// config without it was not baked by the build, so there is nothing to fall back to.
export function getCapabilities() {
  const capabilities = getPaymentConfig().capabilities;

  if (!capabilities) {
    throw new Error('payment.capabilities is missing from the build config: the checkout cannot tell which provider sells what');
  }

  return capabilities;
}

// Get all products
export function getProducts() {
  return getPaymentConfig().products || [];
}

// Find a product by ID
export function getProductById(productId) {
  return getProducts().find(p => p.id === productId) || null;
}

// The feature catalog: feature id → { name, icon, definition, usage? }
export function getFeatureCatalog() {
  return omega.config?.features || {};
}

// One catalog entry, or null when the catalog does not define it
export function getFeature(featureId) {
  return getFeatureCatalog()[featureId] || null;
}

// A product's values map: feature id → number (counted) / true / a string (perk)
export function getProductFeatures(productId) {
  return getProductById(productId)?.features || {};
}

// A product's LIMITS: only the counted features it names a number for. The
// catalog is what decides which those are, so a perk can never be read as one.
export function getProductLimits(productId) {
  const catalog = getFeatureCatalog();
  const values = getProductFeatures(productId);
  const limits = {};

  for (const id of Object.keys(values)) {
    if (isCountedFeature(catalog[id]) && typeof values[id] === 'number') {
      limits[id] = values[id];
    }
  }

  return limits;
}

// Get a product's prices
export function getProductPrices(productId) {
  return getProductById(productId)?.unitAmount || {};
}

/**
 * The one browser read of a product's price. The config validator settles the shape
 * (a bare whole number under a key the product's type sells), so a missing price is a
 * caller asking for one the product does not sell, never a free one.
 *
 * @param {object} product - the catalog product
 * @param {string} key - a cadence, or `once` for a one-time product
 * @returns {number} the price in the smallest unit of the brand's currency, 0 included
 */
export function productAmount(product, key) {
  const unitAmount = product.unitAmount?.[key];

  if (typeof unitAmount !== 'number') {
    throw new Error(`Product "${product.id}" has no "${key}" price`);
  }

  return unitAmount;
}

// The one currency every price of the brand is in
export function getCurrency() {
  return getPaymentConfig().currency || 'USD';
}

/**
 * The currency an account's plan is billed in, the brand's for a record that names none.
 * A plan keeps the one it was bought in, whatever the brand sells in by now.
 *
 * @param {object} subscription - the account's `subscription`
 * @returns {string} an ISO 4217 code
 */
export function billedCurrency(subscription) {
  return subscription.payment?.currency || getCurrency();
}

/**
 * Whether an account's plan is billed in what the brand sells in today. One that is not
 * can neither move to another plan nor take a flat offer.
 *
 * @param {object} subscription - the account's `subscription`
 * @returns {boolean}
 */
export function isBrandCurrency(subscription) {
  return billedCurrency(subscription) === getCurrency();
}

/**
 * One of the brand's own prices as text, in the brand's currency. A plan somebody has, a
 * past order and a refund each name their own, so their amounts go to `moneyText()` itself.
 *
 * @param {number} unitAmount
 * @param {object} [options] - `moneyText()`'s own (`isShort`)
 * @returns {string} empty for anything but a number
 */
export function brandMoney(unitAmount, options) {
  return moneyText(unitAmount, getCurrency(), options);
}
