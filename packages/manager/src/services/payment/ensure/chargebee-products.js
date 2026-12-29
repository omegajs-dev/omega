/**
 * Ensure Chargebee items and item prices exist for all paid products.
 *
 * Uses the Items model (Item Family → Item → Item Price) with deterministic IDs,
 * family {brandId}, item {brandId}-{productId}, and a price for each cadence by
 * chargebeeItemPriceId(): a 404 on one means "create it". A price in another
 * currency has an id of its own, so one that running plans are on is never touched.
 *
 * Legacy plans (product.chargebee.legacyPlanIds, the pre-Items model) are only
 * reported, and one-time 'once' prices aren't managed yet.
 */
const chalk = require('chalk').default;
const { INTERVAL_PER_CADENCE, UNNAMED_CURRENCY, chargebeeItemPriceId, moneyText } = require('@omega.js/config');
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
function getPriceUpdates(price, { unitAmount, trialDays, externalName }) {
  if (price.price !== unitAmount) {
    return { price: unitAmount };
  }

  const updates = {};
  if (trialDays > 0 && price.trial_period !== trialDays) {
    updates.trial_period = trialDays;
    updates.trial_period_unit = 'day';
  }
  if ((price.external_name || '') !== externalName) {
    updates.external_name = externalName;
  }

  return Object.keys(updates).length > 0 ? updates : null;
}

/**
 * Chargebee's refusal of a new price, with where the owner switches a currency on when that is
 * what it lacks. The remedy stands on a line of its own, so the summary keeps the refusal alone.
 */
function withCurrencyRemedy(error, currency) {
  if (/currency/i.test(error.message)) {
    error.message += `\n        ${currency} may not be switched on there: Settings, Configure Chargebee, Currencies`;
  }
  return error;
}

/**
 * Ensure item prices on a Chargebee item match config amounts, in the brand's currency.
 */
async function ensureItemPrices(context, product, itemId) {
  const { brandConfig, brandId, chargebeeApi: api } = context;
  const { currency } = brandConfig.payment;
  // A dry run that would make the item has no price to read
  const existingPrices = itemId ? await api.listItemPricesForItem(itemId) : [];
  const trialDays = product.trial?.days || 0;

  for (const [interval, unitAmount] of Object.entries(product.unitAmount)) {
    if (!unitAmount) {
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

    const priceId = chargebeeItemPriceId(`${brandId}-${product.id}`, interval, currency);
    const amount = moneyText(unitAmount, currency);
    const externalName = `${productDisplayName(brandConfig, product)} (${upperFirst(interval)})`;
    // Chargebee takes no two prices of one name, and the one in dollars keeps the name it had
    const name = currency === UNNAMED_CURRENCY ? externalName : `${externalName} ${currency}`;

    const existing = existingPrices.find((p) => p.id === priceId);
    if (!existing) {
      await change(context, {
        what: `create the price ${priceId} of ${amount}${trialDays > 0 ? ` with ${trialDays} trial days` : ''}`,
        help: notOnSale(`"${name}"`),
        write: async () => {
          try {
            return await api.createItemPrice({
              id: priceId,
              itemId,
              name,
              externalName,
              pricingModel: 'flat_fee',
              price: unitAmount,
              currencyCode: currency,
              periodUnit: mapping.period_unit,
              period: mapping.period,
              ...(trialDays > 0 ? { trialPeriod: trialDays, trialPeriodUnit: 'day' } : {}),
            });
          } catch (error) {
            throw withCurrencyRemedy(error, currency);
          }
        },
      });
      continue;
    }

    if (existing.price === unitAmount) {
      const statusIcon = existing.status === 'active' ? chalk.green('✓') : chalk.yellow('⚠');
      console.log(`        ${statusIcon} ${interval}: ${amount} ${chalk.dim(priceId)}`);
    }

    const updates = getPriceUpdates(existing, { unitAmount, trialDays, externalName });
    if (updates) {
      await change(context, {
        what: updates.price
          ? `change the price ${priceId} from ${moneyText(existing.price, currency)} to ${amount}`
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
      const price = plan.price ? moneyText(plan.price, plan.currency_code) : 'N/A';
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
