/**
 * Ensure a Stripe webhook endpoint exists for this brand's backend.
 *
 * The shared loop (ensureWebhook) also turns on again an endpoint Stripe disabled after
 * repeated failures. This step adds the version: an endpoint made in another API major
 * than STRIPE_API_VERSION is replaced. Skipped for shared Firebase projects (no
 * api.{domain} backend to receive events). Requires OMEGA_WEBHOOK_KEY.
 */
const chalk = require('chalk').default;
const { STRIPE_API_VERSION } = require('@omega.js/config');
const { resolveWebhookUrl, ensureWebhook, diffEventSets } = require('../lib/payment-utils.js');

// Events the backend handles for subscription/payment processing
const ENABLED_EVENTS = [
  // Subscriptions
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'customer.subscription.trial_will_end',

  // Invoices (subscription renewals + failed payments)
  'invoice.created',
  'invoice.paid',
  'invoice.payment_succeeded',
  'invoice.payment_failed',
  'invoice.payment_action_required',

  // One-time purchases (Checkout + charges)
  'checkout.session.completed',
  'charge.succeeded',
  'charge.failed',
  'charge.refunded',

  // Payment intents (covers both subscription and one-time)
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
];

module.exports = async function ensureStripeWebhook(context) {
  const { stripeApi: api } = context;

  if (!api) {
    console.log(`      ${chalk.dim('⊘ Stripe not configured')}`);
    return;
  }

  const { skip, url } = resolveWebhookUrl(context, 'stripe');
  if (skip) {
    return;
  }

  const { data: webhooks = [] } = await api.listWebhookEndpoints();

  // Stripe builds an endpoint's events in the version it was created with and never changes
  // it, so one at this URL in another major (or none) is replaced. Both may deliver one event
  // meanwhile, and the backend keeps one document per event id
  const atUrl = webhooks.filter((wh) => wh.url === url);
  const existing = atUrl.find((wh) => apiMajor(wh.api_version) === apiMajor(STRIPE_API_VERSION));
  for (const outdated of atUrl.filter((wh) => apiMajor(wh.api_version) !== apiMajor(STRIPE_API_VERSION))) {
    console.log(`      ${chalk.yellow('↻')} Webhook ${outdated.id} is in API version ${outdated.api_version || 'none'}, not ${STRIPE_API_VERSION}`);
  }

  const id = await ensureWebhook(context, {
    url,
    webhooks,
    current: existing && {
      id: existing.id,
      off: existing.status === 'disabled',
      drift: diffEventSets(existing.enabled_events || [], ENABLED_EVENTS),
    },
    create: () => api.createWebhookEndpoint(url, ENABLED_EVENTS),
    remove: (webhookId) => api.deleteWebhookEndpoint(webhookId),
    enable: (webhookId) => api.updateWebhookEndpoint(webhookId, { disabled: false }),
    setEvents: (webhookId) => api.updateWebhookEndpoint(webhookId, { enabled_events: ENABLED_EVENTS }),
  });

  return { output: { stripeWebhook: { id } } };
};

/**
 * A Stripe API version's major, the word after the dot ('dahlia'): versions inside
 * one major break nothing
 */
function apiMajor(version) {
  return version?.split('.')[1] || null;
}
