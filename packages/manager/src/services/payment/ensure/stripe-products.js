/**
 * Ensure Stripe products and prices exist for all paid products.
 *
 * A product resolves by its config productId, else by the { brandId, productId }
 * metadata every product we create carries, else it is created, and its id is
 * written back into omega.json5. Prices match by interval, amount and currency; a stale
 * one is archived, since Stripe can't delete a price.
 */
const { isDeepStrictEqual } = require('node:util');
const chalk = require('chalk').default;
const { intervalFor, moneyText } = require('@omega.js/config');
const { change } = require('../../../lib/change.js');
const { ensureProducts, notOnSale, productDisplayName, productImage } = require('../lib/payment-utils.js');

/**
 * Build desired product details from brand/product config.
 * Images are only managed when brand.images.brandmark is configured.
 */
function buildProductDetails(brandConfig, brandId, product) {
  return {
    name: productDisplayName(brandConfig, product),
    description: product.description || brandConfig.brand.description || '',
    images: productImage(brandConfig) ? [productImage(brandConfig)] : null,
    url: brandConfig.brand.url,
    metadata: { brandId, productId: product.id },
  };
}

/**
 * Diff a Stripe product against desired and return the update payload
 */
function getProductUpdates(stripeProduct, desired) {
  const updates = {};

  if (stripeProduct.name !== desired.name) {
    updates.name = desired.name;
  }
  if ((stripeProduct.description || '') !== desired.description) {
    updates.description = desired.description;
  }
  if (stripeProduct.url !== desired.url) {
    updates.url = desired.url;
  }

  if (desired.images && !isDeepStrictEqual(stripeProduct.images || [], desired.images)) {
    updates.images = desired.images;
  }

  // Metadata: ensure all desired keys exist with correct values
  const currentMeta = stripeProduct.metadata || {};
  const metadataUpdates = {};
  for (const [key, value] of Object.entries(desired.metadata)) {
    if (currentMeta[key] !== value) {
      metadataUpdates[key] = value;
    }
  }
  if (Object.keys(metadataUpdates).length > 0) {
    updates.metadata = { ...currentMeta, ...metadataUpdates };
  }

  return Object.keys(updates).length > 0 ? updates : null;
}

/**
 * Put config's amount on sale for each interval of a product, or for its one price. A price on
 * sale at another amount, or in another currency, goes first, inside the same change: refused,
 * the new one is not made.
 *
 * @param {Object} context - Handler context
 * @param {Object} product - Product entry from payment.products
 * @param {string|null} stripeId - The Stripe product, null on a dry run that would make it
 */
async function ensurePrices(context, product, stripeId) {
  const { brandConfig, stripeApi: api } = context;
  const { currency } = brandConfig.payment;
  const activePrices = (stripeId ? await api.listPricesForProduct(stripeId) : []).filter((price) => price.active);
  const intervals = { subscription: Object.keys(product.unitAmount), 'one-time': ['once'] }[product.type] || [];

  for (const interval of intervals) {
    const unitAmount = product.unitAmount[interval];
    if (!unitAmount) {
      continue;
    }

    const amount = moneyText(unitAmount, currency);
    const billed = interval === 'once' ? undefined : intervalFor(interval);
    const onSale = activePrices.filter((price) => price.recurring?.interval === billed);
    // Stripe writes a currency in small letters
    const match = onSale.find((price) => price.unit_amount === unitAmount && price.currency === currency.toLowerCase());
    if (match) {
      console.log(`        ${chalk.green('✓')} ${interval}: ${amount} ${chalk.dim(match.id)}`);
      continue;
    }

    const name = productDisplayName(brandConfig, product);
    const now = onSale.map((price) => moneyText(price.unit_amount, price.currency)).join(' and ');
    await change(context, {
      what: `${now ? `replace the price ${now} by` : 'create the price'} ${amount} (${interval}) of "${name}"`,
      help: notOnSale(`"${name}" (${interval})`),
      write: async () => {
        for (const old of onSale) {
          await api.archivePrice(old.id);
        }
        return interval === 'once'
          ? api.createOneTimePrice(stripeId, unitAmount, currency)
          : api.createRecurringPrice(stripeId, unitAmount, interval, currency);
      },
    });
  }
}

module.exports = async function ensureStripeProducts(context) {
  const { brandConfig, brandId, stripeApi: api } = context;

  if (!api) {
    console.log(`      ${chalk.dim('⊘ Stripe not configured')}`);
    return;
  }

  let catalog = null; // Lazy-listed only when a product has no configured ID

  /** The Stripe product: config's id, else the one carrying our metadata. */
  async function resolveProduct(product) {
    if (product.stripe?.productId) {
      return api.getProduct(product.stripe.productId);
    }

    catalog = catalog || await api.listAllProducts();
    const match = catalog.find((p) =>
      p.active !== false
      && p.metadata?.brandId === brandId
      && p.metadata?.productId === product.id
    );
    if (match) {
      console.log(`        ${chalk.green('✓')} Matched existing product by metadata: ${chalk.dim(match.id)}`);
    }
    return match || null;
  }

  await ensureProducts(context, {
    provider: 'stripe',
    find: async (product) => {
      const live = await resolveProduct(product);
      return live && { id: live.id, updates: getProductUpdates(live, buildProductDetails(brandConfig, brandId, product)) };
    },
    make: (product) => {
      const { name, description, images, url, metadata } = buildProductDetails(brandConfig, brandId, product);
      return api.createProduct({ name, ...metadata, description, images: images || undefined, url });
    },
    correct: (id, updates) => api.updateProduct(id, updates),
    prices: (product, id) => ensurePrices(context, product, id),
  });
};
