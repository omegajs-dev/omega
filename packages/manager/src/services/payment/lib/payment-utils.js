/**
 * What the steps of the three providers share: the paid products and how one is named and
 * pictured, the address of the webhook, and the two loops every provider goes through.
 *
 * ensureProducts() takes each product from finding it to its prices, and ensureWebhook()
 * leaves one working webhook on the brand's API. Each provider has its own model of a price,
 * so the logic of a price stays in that provider's step.
 */
const chalk = require('chalk').default;
const { apiAddress } = require('@omega.js/config');
const { absoluteBrandImage } = require('../../../lib/brand.js');
const { change, firstLine } = require('../../../lib/change.js');
const { writeBrandConfig, requireWritable } = require('../../../lib/config-write.js');
const { requireGeneratedKey } = require('../../../lib/env-secret.js');
const { redactWebhookUrl, hidingKey } = require('../../../lib/webhook-key.js');

/**
 * Products the providers manage: priced and not archived. Free tiers have
 * no prices; archived products keep their provider objects but stop being
 * reconciled.
 *
 * @param {Object} brandConfig - Merged brand config
 * @returns {Array} Paid, non-archived products
 */
function paidProducts(brandConfig) {
  return (brandConfig.payment?.products || []).filter((p) => p.unitAmount && !p.archived);
}

/**
 * The provider-facing product name: "{Brand} - {Product}".
 *
 * @param {Object} brandConfig - Merged brand config
 * @param {Object} product - Product entry from payment.products
 * @returns {string} Display name
 */
function productDisplayName(brandConfig, product) {
  return `${brandConfig.brand.name} - ${product.name}`;
}

/**
 * The product image URL: brand.images.brandmark when configured, else null
 * (providers keep whatever image they have; the diff skips images entirely).
 *
 * @param {Object} brandConfig - Merged brand config
 * @returns {string|null} Image URL or null
 */
function productImage(brandConfig) {
  return absoluteBrandImage(brandConfig, 'brandmark');
}

/**
 * What a refused price or plan means, for the `help` of its change. It prints whichever call was
 * refused, and an old price that could not be taken off is still sold, so it says "may".
 *
 * @param {string} what - What it is the price of, e.g. `"Acme - Plus" (monthly)`
 * @returns {string}
 */
function notOnSale(what) {
  return `${what} may not be on sale until a run makes the new one`;
}

// Where a product keeps the id a provider gave it
const idPath = (product, provider) => `payment.products[id=${product.id}].${provider}.productId`;

/**
 * Refuse a product whose id could not be saved once it is made. A writeback never adds a row to
 * a list, and a product its company names has none in the brand's own file.
 *
 * @param {Object} context - Handler context
 * @param {string} provider - The key of payment.products[] that holds the id
 * @throws {Error} With the writer's reason and the rows to add, before anything is made
 */
function requireSavableIds(context, provider) {
  const unsavable = [];

  for (const product of paidProducts(context.brandConfig).filter((each) => !each[provider]?.productId)) {
    try {
      requireWritable(context, idPath(product, provider), 'id');
    } catch (error) {
      unsavable.push({ product, reason: firstLine(error) });
    }
  }
  if (unsavable.length === 0) return;

  throw new Error([
    `nothing is made: the ${provider} id of ${unsavable.map(({ product }) => product.id).join(', ')} could not be saved in config/omega.json5 (${unsavable[0].reason})`,
    'Add each of these rows to payment.products of that file. A list there replaces the one of the company, so it names every product the brand sells:',
    ...unsavable.map(({ product }) => JSON.stringify(product)),
  ].join('\n        '));
}

/**
 * Make the provider hold each paid product as config has it: the product first, then its
 * prices, so a product that was not made gets none. Its id is saved at once, before anything
 * later can be refused or break. A dry run lists the prices of a product still to be made.
 *
 * @param {Object} context - Handler context
 * @param {string} [spec.provider] - The key of payment.products[] that holds the id; none for a provider that takes omega's own ids
 * @param {Function} spec.find - (product) => `{ id, updates }`, `updates` the fields to correct or null; null when there is none
 * @param {Function} spec.make - (product) => the call that makes it, answering with its `id`
 * @param {Function} spec.correct - (id, updates) => the call that corrects it
 * @param {Function} spec.prices - (product, id) => its prices; the id is null on a dry run that would make it
 */
async function ensureProducts(context, { provider, find, make, correct, prices }) {
  const { brandConfig, options } = context;
  if (provider) requireSavableIds(context, provider);

  for (const product of paidProducts(brandConfig)) {
    console.log(`      ${chalk.bold(product.name)} (${product.id}):`);
    const label = `the product "${productDisplayName(brandConfig, product)}"`;

    const found = await find(product);
    let id = found?.id ?? null;

    if (found) {
      console.log(`        ${chalk.green('✓')} Product exists: ${chalk.dim(id)}`);
      if (found.updates) {
        await change(context, {
          what: `correct ${Object.keys(found.updates).join(', ')} of ${label}`,
          write: () => correct(id, found.updates),
        });
      }
    } else {
      const made = await change(context, { what: `create ${label}`, write: () => make(product) });
      if (!made && !options?.dryRun) continue;
      id = made?.answer.id ?? null;
    }

    if (provider && id && id !== product[provider]?.productId) {
      writeBrandConfig(context, { [idPath(product, provider)]: id });
    }

    await prices(product, id);
  }
}

/**
 * The brand backend's payment webhook URL for a provider.
 * Requires OMEGA_WEBHOOK_KEY, which the payment service's setup mints.
 *
 * @param {Object} brandConfig - Merged brand config
 * @param {string} provider - 'stripe' | 'paypal' | 'chargebee'
 * @param {string} [brandId] - Included as &brand= (chargebee only)
 * @param {Object} [options]
 * @param {Object} [options.env] - The env object holding the key (default `process.env`)
 * @returns {string} Webhook URL, on the brand's `apiAddress`
 * @throws {Error} When the key is absent, or the brand url derives no API address
 */
function buildWebhookUrl(brandConfig, provider, brandId, { env = process.env } = {}) {
  const key = requireGeneratedKey(env, 'OMEGA_WEBHOOK_KEY', 'payment');
  const api = apiAddress(brandConfig.brand.url, brandConfig.cloud?.config?.projectId);
  if (!api) {
    throw new Error(`brand.url ${brandConfig.brand.url} derives no API address for the ${provider} webhook: a default Pages host needs cloud.config.projectId`);
  }
  const brandParam = brandId ? `&brand=${brandId}` : '';

  return `${api}/omega/payments/webhook?provider=${provider}${brandParam}&key=${key}`;
}

/**
 * Whether the brand can take a payment webhook, and its URL: the payment twin
 * of `resolveParentHost` (lib/company-webhook.js). A brand on a shared Firebase
 * project deploys no backend, so no api.{domain} exists to receive events.
 * Prints the skip line itself, so every provider says it the same way.
 *
 * @param {Object} context - The operation context: `brandConfig` and `options.env`
 * @param {string} provider - 'stripe' | 'paypal' | 'chargebee'
 * @param {string} [brandId] - Included as &brand= (chargebee only)
 * @returns {{ skip: 'shared' }|{ url: string }}
 */
function resolveWebhookUrl(context, provider, brandId) {
  const { brandConfig, options } = context;
  const { env = process.env } = options || {};

  if (brandConfig.cloud?.shared === true) {
    console.log(`      ${chalk.dim('⊘ Shared Firebase project: no brand API for webhooks')}`);
    return { skip: 'shared' };
  }

  return { url: buildWebhookUrl(brandConfig, provider, brandId, { env }) };
}

/**
 * Every webhook on the brand's API but the one to keep: a second one at the same address, or
 * one with an old key or an old form of it. A webhook on another host belongs to whatever
 * else the account runs and is never touched.
 *
 * @param {Array} webhooks - The provider's webhooks, each carrying `id` and `url`
 * @param {string} wantedUrl - A buildWebhookUrl() result
 * @param {string|undefined} keptId - The id of the one to keep, undefined when it is still to be made
 * @returns {Array} The others, in list order
 */
function otherWebhooks(webhooks, wantedUrl, keptId) {
  const wanted = new URL(wantedUrl);

  return webhooks.filter((webhook) => {
    const url = webhook.id !== keptId && webhook.url ? URL.parse(webhook.url) : null;

    return !!url && url.host === wanted.host && url.pathname === wanted.pathname;
  });
}

/**
 * Leave one webhook on the brand's API: the wanted one is made, or turned on and corrected, and
 * the others go once it works. While it does not they stay: a brand is never left with none.
 *
 * @param {Object} context - Handler context
 * @param {string} spec.url - A buildWebhookUrl() result
 * @param {Array} spec.webhooks - The provider's webhooks, each carrying `id` and `url`
 * @param {Object} [spec.current] - The one to keep: `{ id, off, drift }`, `drift` a diffEventSets() result
 * @param {Function} spec.create - () => the call, and `spec.remove`, `spec.enable`: (id) => the call
 * @param {Function} [spec.setEvents] - (id) => the call; none for a provider that does not show the events
 * @returns {Promise<string|null>} The id of the webhook in place, null when there is none
 */
async function ensureWebhook(context, { url, webhooks, current, create, remove, enable, setEvents }) {
  const { options } = context;
  const address = redactWebhookUrl(url);
  let id = current?.id ?? null;
  let works = Boolean(current);

  if (!current) {
    const made = await change(context, { what: `create the webhook ${address}`, write: () => hidingKey(url, create) });
    id = made?.answer.id ?? null;
    works = Boolean(made);
  } else if (current.off) {
    works = Boolean(await change(context, {
      what: `turn the webhook ${id} on again at ${address}`,
      write: () => hidingKey(url, () => enable(id)),
    }));
  } else if (!current.drift) {
    console.log(`      ${chalk.green('✓')} Webhook up to date ${chalk.dim(`(${id}) ${address}`)}`);
  }

  if (current?.drift && setEvents) {
    const { missing, extra } = current.drift;
    if (missing.length > 0) console.log(`      Adding events: ${chalk.cyan(missing.join(', '))}`);
    if (extra.length > 0) console.log(`      Removing events: ${chalk.dim(extra.join(', '))}`);

    const corrected = await change(context, {
      what: `correct the events of the webhook ${id}`,
      write: () => hidingKey(url, () => setEvents(id)),
    });
    works = works && Boolean(corrected);
  }

  for (const old of otherWebhooks(webhooks, url, current?.id)) {
    if (!works && !options?.dryRun) {
      console.log(`      ${chalk.dim(`⊘ The old webhook ${old.id} stays until the new one works`)}`);
      continue;
    }
    await change(context, {
      what: `delete the old webhook ${old.id} at ${redactWebhookUrl(old.url)}`,
      write: () => hidingKey(old.url, () => remove(old.id)),
    });
  }

  return id;
}

/**
 * Diff current webhook events against desired.
 *
 * @param {string[]} currentEvents - Events on the endpoint now
 * @param {string[]} desiredEvents - Events the backend handles
 * @returns {{ missing: string[], extra: string[] }|null} Diff, or null when converged
 */
function diffEventSets(currentEvents, desiredEvents) {
  const currentSet = new Set(currentEvents);
  const desiredSet = new Set(desiredEvents);

  const missing = desiredEvents.filter((e) => !currentSet.has(e));
  const extra = [...currentSet].filter((e) => !desiredSet.has(e));

  return (missing.length > 0 || extra.length > 0)
    ? { missing, extra }
    : null;
}

module.exports = {
  paidProducts,
  productDisplayName,
  productImage,
  ensureProducts,
  notOnSale,
  resolveWebhookUrl,
  ensureWebhook,
  diffEventSets,
};
