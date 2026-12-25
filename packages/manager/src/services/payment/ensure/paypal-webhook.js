/**
 * Ensure a PayPal webhook endpoint exists for this brand's backend, through the shared
 * loop (ensureWebhook), its event_types corrected when they drift. PayPal has no off
 * state for a webhook, so this step passes no `enable`. Skipped for shared Firebase
 * projects (no api.{domain} backend to receive events). Requires OMEGA_WEBHOOK_KEY.
 */
const chalk = require('chalk').default;
const { resolveWebhookUrl, ensureWebhook, diffEventSets } = require('../lib/payment-utils.js');

// Events the backend handles for PayPal subscription/payment processing
const ENABLED_EVENTS = [
  // Subscriptions
  'BILLING.SUBSCRIPTION.CREATED',
  'BILLING.SUBSCRIPTION.ACTIVATED',
  'BILLING.SUBSCRIPTION.UPDATED',
  'BILLING.SUBSCRIPTION.CANCELLED',
  'BILLING.SUBSCRIPTION.SUSPENDED',
  'BILLING.SUBSCRIPTION.EXPIRED',
  'BILLING.SUBSCRIPTION.PAYMENT.FAILED',
  'BILLING.SUBSCRIPTION.RE-ACTIVATED',

  // One-time purchases (Orders/Checkout)
  'CHECKOUT.ORDER.COMPLETED',
  'CHECKOUT.ORDER.APPROVED',

  // Payment captures and sales
  'PAYMENT.SALE.COMPLETED',
  'PAYMENT.SALE.DENIED',
  'PAYMENT.SALE.REFUNDED',
  'PAYMENT.CAPTURE.COMPLETED',
  'PAYMENT.CAPTURE.DENIED',
  'PAYMENT.CAPTURE.REFUNDED',

  // Invoices
  'INVOICING.INVOICE.CREATED',
  'INVOICING.INVOICE.PAID',
  'INVOICING.INVOICE.CANCELLED',
];

module.exports = async function ensurePayPalWebhook(context) {
  const { paypalApi: api } = context;

  if (!api) {
    console.log(`      ${chalk.dim('⊘ PayPal not configured')}`);
    return;
  }

  const { skip, url } = resolveWebhookUrl(context, 'paypal');
  if (skip) {
    return;
  }

  const { webhooks = [] } = await api.listWebhooks();
  const existing = webhooks.find((wh) => wh.url === url);

  const id = await ensureWebhook(context, {
    url,
    webhooks,
    current: existing && {
      id: existing.id,
      drift: diffEventSets((existing.event_types || []).map((e) => e.name || e), ENABLED_EVENTS),
    },
    create: () => api.createWebhook(url, ENABLED_EVENTS),
    remove: (webhookId) => api.deleteWebhook(webhookId),
    // PayPal's webhook update is JSON Patch
    setEvents: (webhookId) => api.updateWebhook(webhookId, [
      { op: 'replace', path: '/event_types', value: ENABLED_EVENTS.map((name) => ({ name })) },
    ]),
  });

  return { output: { paypalWebhook: { id } } };
};
