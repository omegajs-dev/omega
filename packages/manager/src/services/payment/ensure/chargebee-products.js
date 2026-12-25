/**
 * Ensure Chargebee items and item prices exist for all paid products.
 *
 * Uses the Items model (Item Family → Item → Item Price) with deterministic IDs,
 * family {brandId}, item {brandId}-{productId}, price
 * {brandId}-{productId}-{interval}: a 404 on one means "create it".
 *
 * Legacy plans (product.chargebee.legacyPlanIds, the pre-Items model) are only
 * reported, and one-time 'once' prices aren't managed yet.
 */
const chalk = require('chalk').default;
const { INTERVAL_PER_CADENCE } = require('@omega.js/config');
const { upperFirst } = require('@omega.js/client/modules/text-case.js');
const { change } = require('../../../lib/change.js');
const { ensureProducts, notOnSale, paidProducts, productDisplayName } = require('../lib/payment-utils.js');

// Map config interval names to Chargebee period units
// (Chargebee does not support daily billing cycles)
const INTERVAL_MAP = Object.fromEntries(
  Object.entries(INTERVAL_PER_CADENCE)
    .filter(([cadence]) => cadence !== 'daily')
    .map(([cadence, unit]) => [cadence, { period_unit: unit, period: 1 }])
);

// Map product types to Chargebee item types
const TYPE_MAP = {
  subscription: 'plan',
  'one-time': 'charge',
};

/**
 * Whether Chargebee has no such resource: the status the client opens its message with, since
 * the words of another refusal may hold a 404 too (a price, an id)
 */
function isNotFound(error) {
  return /^[^(]*\(404 /.test(error.message);
}

/**
 * Read one resource by its id, null when Chargebee has none
 */
async function readOrNull(read) {
  try {
    return await read();
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
    return null;
  }
}

/**
 * Build desired item details from brand/product config
 */
function buildItemDetails(brandConfig, brandId, product) {
  return {
    name: productDisplayName(brandConfig, product),
    externalName: product.name,
    description: product.description || brandConfig.brand.description || '',
    redirectUrl: brandConfig.brand.url,
    metadata: { brandId, productId: product.id },
  };
}

/**
 * Diff a Chargebee item against desired and return the update payload
 */
function getItemUpdates(chargebeeItem, desired) {
  const updates = {};

  if (chargebeeItem.name !== desired.name) {
    updates.name = desired.name;
  }
  if ((chargebeeItem.external_name || '') !== desired.externalName) {
    updates.external_name = desired.externalName;
  }
  if ((chargebeeItem.description || '') !== desired.description) {
    updates.description = desired.description;
  }
  if ((chargebeeItem.redirect_url || '') !== desired.redirectUrl) {
    updates.redirect_url = desired.redirectUrl;
  }

  const existingMeta = parseMetadata(chargebeeItem.metadata);
  if (existingMeta.brandId !== desired.metadata.brandId || existingMeta.productId !== desired.metadata.productId) {
    updates.metadata = JSON.stringify(desired.metadata);
  }

  return Object.keys(updates).length > 0 ? updates : null;
}

/**
 * Parse Chargebee metadata (may be a JSON string or object)
 */
function parseMetadata(metadata) {
  if (!metadata) {
    return {};
  }
  if (typeof metadata === 'string') {
    try {
      return JSON.parse(metadata);
    } catch {
      return {};
    }
  }
  return metadata;
}

/**
 * Ensure the Item Family for this brand exists (family ID = brandId)
 *
 * @returns {Promise<boolean>} Whether its items can follow: it is there, or a dry run would make it
 */
async function ensureItemFamily(context, familyId) {
  const { brandConfig, chargebeeApi: api, options } = context;
  const { name, description } = brandConfig.brand;

  const family = await readOrNull(() => api.getItemFamily(familyId));
  if (!family) {
    const made = await change(context, {
      what: `create the item family ${familyId} "${name}"`,
      write: () => api.createItemFamily({ id: familyId, name, description: description || '' }),
    });
    return Boolean(made || options?.dryRun);
  }

  console.log(`      ${chalk.green('✓')} Item Family: ${chalk.dim(family.id)}`);

  if (family.name !== name) {
    await change(context, {
      what: `rename the item family "${family.name}" to "${name}"`,
      write: () => api.updateItemFamily(familyId, { name }),
    });
  }
  return true;
}

/**
 * Diff a Chargebee item price against desired and return the update payload. A new
 * amount goes alone; the minor fields follow on a price at the right amount.
 */
function getPriceUpdates(price, { cents, trialDays, name }) {
  if (price.price !== cents) {
    return { price: cents };
  }

  const updates = {};
  if (trialDays > 0 && price.trial_period !== trialDays) {
    updates.trial_period = trialDays;
    updates.trial_period_unit = 'day';
  }
  if ((price.external_name || '') !== name) {
    updates.external_name = name;
  }

  return Object.keys(updates).length > 0 ? updates : null;
}

/**
 * Ensure item prices on a Chargebee item match config amounts.
 * Deterministic price IDs: {brandId}-{productId}-{interval}
 */
async function ensureItemPrices(context, product, itemId) {
  const { brandConfig, brandId, chargebeeApi: api } = context;
  // A dry run that would make the item has no price to read
  const existingPrices = itemId ? await api.listItemPricesForItem(itemId) : [];
  const trialDays = product.trial?.days || 0;

  for (const interval of Object.keys(product.prices)) {
    const amount = product.prices[interval];

    if (!amount) {
      continue;
    }

    const mapping = INTERVAL_MAP[interval];

    // One-time 'once' prices aren't managed yet (charge-type items exist
    // without prices; checkout uses ad-hoc charges)
    if (!mapping && interval === 'once') {
      console.log(`        ${chalk.dim('⊘ once: one-time charge prices not managed yet')}`);
      continue;
    }

    if (!mapping) {
      throw new Error(`Chargebee does not support "${interval}" billing cycle. Use weekly, monthly, or annually instead.`);
    }

    const cents = Math.round(amount * 100);
    const priceId = `${brandId}-${product.id}-${interval}`;
    const name = `${productDisplayName(brandConfig, product)} (${upperFirst(interval)})`;

    const existing = existingPrices.find((p) => p.id === priceId);
    if (!existing) {
      await change(context, {
        what: `create the price ${priceId} of $${amount}${trialDays > 0 ? ` with ${trialDays} trial days` : ''}`,
        help: notOnSale(`"${name}"`),
        write: () => api.createItemPrice({
          id: priceId,
          itemId,
          name,
          externalName: name,
          pricingModel: 'flat_fee',
          price: cents,
          currencyCode: 'USD',
          periodUnit: mapping.period_unit,
          period: mapping.period,
          ...(trialDays > 0 ? { trialPeriod: trialDays, trialPeriodUnit: 'day' } : {}),
        }),
      });
      continue;
    }

    if (existing.price === cents) {
      const statusIcon = existing.status === 'active' ? chalk.green('✓') : chalk.yellow('⚠');
      console.log(`        ${statusIcon} ${interval}: $${amount} ${chalk.dim(priceId)}`);
    }

    const updates = getPriceUpdates(existing, { cents, trialDays, name });
    if (updates) {
      await change(context, {
        what: updates.price
          ? `change the price ${priceId} from $${existing.price / 100} to $${amount}`
          : `correct ${Object.keys(updates).join(', ')} of the price ${priceId}`,
        write: () => api.updateItemPrice(priceId, updates),
      });
    }
  }
}

/**
 * Report legacy Chargebee plans (the pre-Items model) read-only: the
 * backend needs to know they still resolve; nothing modifies them.
 */
async function logLegacyPlans(api, products) {
  const legacyIds = new Map(); // planId → productId
  for (const product of products) {
    for (const id of product.chargebee?.legacyPlanIds || []) {
      legacyIds.set(id, product.id);
    }
  }

  if (legacyIds.size === 0) {
    return;
  }

  console.log(`      ${chalk.dim('Legacy Chargebee plans:')}`);

  for (const [legacyPlanId, productId] of legacyIds) {
    try {
      const plan = await api.getPlan(legacyPlanId);
      const statusColor = plan.status === 'active' ? chalk.green : chalk.yellow;
      const price = plan.price ? `$${plan.price / 100}` : 'N/A';
      const period = plan.period_unit ? `/${plan.period}${plan.period_unit}` : '';

      console.log(`        ${chalk.green('✓')} ${chalk.dim(legacyPlanId)} → ${productId}: ${statusColor(plan.status)} ${price}${period} "${plan.name || ''}"`);
    } catch (error) {
      if (isNotFound(error)) {
        console.log(`        ${chalk.yellow('⚠')} ${chalk.dim(legacyPlanId)} → ${productId}: ${chalk.red('not found')}`);
      } else {
        console.log(`        ${chalk.yellow('⚠')} ${chalk.dim(legacyPlanId)} → ${productId}: ${chalk.dim(error.message)}`);
      }
    }
  }
}

module.exports = async function ensureChargebeeProducts(context) {
  const { brandConfig, brandId, chargebeeApi: api } = context;

  if (!api) {
    console.log(`      ${chalk.dim('⊘ Chargebee not configured')}`);
    return;
  }

  // Every item sits in the brand's family, so with no family there is nothing more to make
  if (!await ensureItemFamily(context, brandId)) {
    return;
  }

  const itemIdOf = (product) => `${brandId}-${product.id}`;
  await ensureProducts(context, {
    find: async (product) => {
      const item = await readOrNull(() => api.getItem(itemIdOf(product)));
      return item && { id: itemIdOf(product), updates: getItemUpdates(item, buildItemDetails(brandConfig, brandId, product)) };
    },
    make: (product) => api.createItem({
      ...buildItemDetails(brandConfig, brandId, product),
      id: itemIdOf(product),
      type: TYPE_MAP[product.type],
      itemFamilyId: brandId,
    }),
    correct: (id, updates) => api.updateItem(id, updates),
    prices: (product, id) => ensureItemPrices(context, product, id),
  });

  await logLegacyPlans(api, paidProducts(brandConfig));
};
