/**
 * Shared helpers for the payment operations — the paid-product filter, the
 * provider-facing product identity (display name + image), the backend
 * webhook URL, and the event-set diff. omega-manager duplicated these across
 * the stripe/paypal/chargebee handlers (and hardcoded the company CDN for
 * product images — the image is brand.images.brandmark config now).
 */
const chalk = require('chalk').default;
const { apiAddress } = require('@omega.js/config');
const { absoluteBrandImage } = require('../../../lib/brand.js');
const { requireGeneratedKey } = require('../../../lib/env-secret.js');

/**
 * Products the providers manage: priced and not archived. Free tiers have
 * no prices; archived products keep their provider objects but stop being
 * reconciled.
 *
 * @param {Object} brandConfig - Merged brand config
 * @returns {Array} Paid, non-archived products
 */
function paidProducts(brandConfig) {
  return (brandConfig.payment?.products || []).filter((p) => p.prices && !p.archived);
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
 * The product image URL — brand.images.brandmark when configured, else null
 * (providers keep whatever image they have; the diff skips images entirely).
 *
 * @param {Object} brandConfig - Merged brand config
 * @returns {string|null} Image URL or null
 */
function productImage(brandConfig) {
  return absoluteBrandImage(brandConfig, 'brandmark');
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
 * Webhook URL with the key query param redacted — the ONLY form safe to print
 * (campaigns/newsletter build the same URL and never print it at all).
 *
 * @param {string} url - A buildWebhookUrl() result
 * @returns {string} URL with key=***
 */
function redactWebhookUrl(url) {
  return url.replace(/([?&]key=)[^&]*/, '$1***');
}

/**
 * The endpoints on the brand's OWN webhook host that are NOT the desired URL —
 * legacy twins (omega-manager's `?processor=` form, an old key) that keep
 * receiving every event and answering 400. Exactly one endpoint per host
 * survives a manage run; endpoints on other hosts belong to whatever else the
 * account runs and are never touched.
 *
 * @param {Array} endpoints - Provider webhook objects carrying a `url`
 * @param {string} desiredUrl - A buildWebhookUrl() result
 * @returns {Array} The stale endpoints, in list order
 */
function staleWebhookEndpoints(endpoints, desiredUrl) {
  const desired = new URL(desiredUrl);

  return endpoints.filter((endpoint) => {
    if (!endpoint.url || endpoint.url === desiredUrl) {
      return false;
    }

    const url = URL.parse(endpoint.url);

    return !!url && url.host === desired.host && url.pathname === desired.pathname;
  });
}

/**
 * Delete every stale endpoint on the brand's API host, one line each; a dry
 * run names each and deletes nothing.
 *
 * @param {Object} params
 * @param {Array} params.webhooks - The provider's endpoints, each carrying `id` and `url`
 * @param {string} params.desiredUrl - A buildWebhookUrl() result
 * @param {(id: string) => Promise<*>} params.remove - The provider's own delete call
 * @param {boolean} [params.dryRun]
 */
async function deleteStaleWebhooks({ webhooks, desiredUrl, remove, dryRun }) {
  for (const stale of staleWebhookEndpoints(webhooks, desiredUrl)) {
    if (dryRun) {
      console.log(`      ${chalk.cyan('-')} Would delete stale webhook ${chalk.dim(redactWebhookUrl(stale.url))} ${chalk.yellow('[DRY RUN]')}`);
      continue;
    }

    await remove(stale.id);
    console.log(`      ${chalk.yellow('⚠')} Deleted stale webhook ${chalk.dim(`(${stale.id})`)} ${redactWebhookUrl(stale.url)}`);
  }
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
  resolveWebhookUrl,
  redactWebhookUrl,
  deleteStaleWebhooks,
  diffEventSets,
};
