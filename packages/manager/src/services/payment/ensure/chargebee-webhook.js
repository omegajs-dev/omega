/**
 * Ensure a Chargebee webhook endpoint exists for this brand's backend, through the shared
 * loop (ensureWebhook). Its URL carries &brand={brandId}, since one Chargebee site can
 * serve several brands. The API does not return enabled_events, so this step passes no
 * `setEvents`: events are set on create alone, and changing them means delete + recreate.
 * Skipped for shared Firebase projects. Requires OMEGA_WEBHOOK_KEY.
 */
const chalk = require('chalk').default;
const { resolveWebhookUrl, ensureWebhook } = require('../lib/payment-utils.js');

// Events the backend handles for Chargebee subscription/payment processing
const ENABLED_EVENTS = [
  // Subscriptions
  'subscription_created',
  'subscription_started',
  'subscription_activated',
  'subscription_changed',
  'subscription_cancelled',
  'subscription_paused',
  'subscription_resumed',
  'subscription_renewed',
  'subscription_reactivated',
  'subscription_trial_end_reminder',

  // Payments
  'payment_succeeded',
  'payment_failed',
  'payment_refunded',

  // Invoices
  'invoice_generated',
  'invoice_updated',
];

module.exports = async function ensureChargebeeWebhook(context) {
  const { brandConfig, brandId, chargebeeApi: api } = context;

  if (!api) {
    console.log(`      ${chalk.dim('⊘ Chargebee not configured')}`);
    return;
  }

  const { skip, url } = resolveWebhookUrl(context, 'chargebee', brandId);
  if (skip) {
    return;
  }

  const webhooks = await api.listWebhooks();
  const existing = webhooks.find((wh) => wh.url === url);

  const id = await ensureWebhook(context, {
    url,
    webhooks,
    current: existing && { id: existing.id, off: existing.disabled === true },
    create: () => api.createWebhook({ url, name: `${brandConfig.brand.name} Backend`, eventTypes: ENABLED_EVENTS }),
    remove: (webhookId) => api.deleteWebhook(webhookId),
    enable: (webhookId) => api.updateWebhook(webhookId, { status: 'active' }),
  });

  return { output: { chargebeeWebhook: { id } } };
};
