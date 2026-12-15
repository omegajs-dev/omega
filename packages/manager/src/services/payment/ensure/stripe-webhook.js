/**
 * Ensure a Stripe webhook endpoint exists for this brand's backend.
 *
 * Matches by exact URL, deletes every OTHER endpoint on the brand's API host
 * (stale twins — one endpoint per host, and endpoints on other hosts are never
 * touched), re-enables endpoints Stripe auto-disabled after repeated failures,
 * diffs enabled_events, updates when drifted, creates when missing, and replaces
 * one made in another API major than STRIPE_API_VERSION. Skipped for
 * shared Firebase projects (no api.{domain} backend to receive events).
 * Requires OMEGA_WEBHOOK_KEY.
 */
const chalk = require('chalk').default;
const { STRIPE_API_VERSION } = require('@omega.js/config');
const { buildWebhookUrl, diffEventSets, redactWebhookUrl, staleWebhookEndpoints } = require('../lib/payment-utils.js');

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
  const { brandConfig, stripeApi: api, options } = context;
  const { dryRun = false, env = process.env } = options || {};

  if (!api) {
    console.log(`      ${chalk.dim('⊘ Stripe not configured')}`);
    return {};
  }

  // Shared Firebase project — no backend deploys from this brand, so api.{domain} doesn't exist
  if (brandConfig.cloud?.shared === true) {
    console.log(`      ${chalk.dim('⊘ Shared Firebase project — no brand API for webhooks')}`);
    return {};
  }

  if (!env.OMEGA_WEBHOOK_KEY) {
    // Unreachable by design: the key is OMEGA's own (`generated:` in
    // the env schema) and the payment service's setup mints it through the
    // shared contract before any operation runs. Absent here = broken wiring.
    throw new Error('OMEGA_WEBHOOK_KEY absent after the payment setup ran — its REQUIRES entry or its requestServiceInput call is missing');
  }

  const desiredUrl = buildWebhookUrl(brandConfig, 'stripe', undefined, { env });

  const { data: webhooks = [] } = await api.listWebhookEndpoints();

  // ONE endpoint on the brand's API host, the desired URL: legacy twins there receive
  // every event and answer 400 forever. A version replacement below creates the new
  // endpoint before it deletes the old, so two exist at that URL for a moment.
  for (const stale of staleWebhookEndpoints(webhooks, desiredUrl)) {
    if (dryRun) {
      console.log(`      ${chalk.cyan('-')} Would delete stale webhook ${chalk.dim(redactWebhookUrl(stale.url))} ${chalk.yellow('[DRY RUN]')}`);
      continue;
    }

    await api.deleteWebhookEndpoint(stale.id);
    console.log(`      ${chalk.yellow('⚠')} Deleted stale webhook ${chalk.dim(`(${stale.id})`)} ${redactWebhookUrl(stale.url)}`);
  }

  // Stripe builds an endpoint's events in the version it was created with and never
  // changes it, so one at this URL in another major (or none) is replaced: the new one
  // first, then the old, while the backend keeps one document per event id
  const atUrl = webhooks.filter((wh) => wh.url === desiredUrl);
  const existing = atUrl.find((wh) => apiMajor(wh.api_version) === apiMajor(STRIPE_API_VERSION));
  const outdated = atUrl.filter((wh) => wh !== existing);

  if (!existing) {
    return createWebhook({ api, desiredUrl, outdated, dryRun });
  }

  // A replacement a run left half done: the current one exists, the old one goes
  await deleteOutdated({ api, outdated, dryRun });

  // Re-enable if disabled (Stripe auto-disables after too many failures)
  if (existing.status === 'disabled') {
    if (dryRun) {
      console.log(`      ${chalk.cyan('~')} Would re-enable disabled webhook ${chalk.yellow('[DRY RUN]')}`);
    } else {
      console.log(`      ${chalk.yellow('⚠')} Webhook is disabled, re-enabling...`);
      await api.updateWebhookEndpoint(existing.id, { disabled: false });
      console.log(`      ${chalk.green('✓')} Webhook re-enabled`);
    }
  }

  const diff = diffEventSets(existing.enabled_events || [], ENABLED_EVENTS);

  if (!diff) {
    console.log(`      ${chalk.green('✓')} Webhook up to date ${chalk.dim(`(${existing.id})`)}`);
    return { output: { stripeWebhook: { id: existing.id, updated: false } } };
  }

  if (diff.missing.length > 0) {
    console.log(`      Adding events: ${chalk.cyan(diff.missing.join(', '))}`);
  }
  if (diff.extra.length > 0) {
    console.log(`      Removing events: ${chalk.dim(diff.extra.join(', '))}`);
  }

  if (dryRun) {
    console.log(`      ${chalk.cyan('~')} Would update webhook events ${chalk.yellow('[DRY RUN]')}`);
    return { output: { stripeWebhook: { id: existing.id, planned: 'update' } } };
  }

  await api.updateWebhookEndpoint(existing.id, { enabled_events: ENABLED_EVENTS });
  console.log(`      ${chalk.green('✓')} Webhook events updated ${chalk.dim(`(${existing.id})`)}`);

  return { output: { stripeWebhook: { id: existing.id, updated: true } } };
};

/**
 * Create the endpoint in STRIPE_API_VERSION, then delete the ones it replaces
 * @returns {Promise<object>} The operation's output
 */
async function createWebhook({ api, desiredUrl, outdated, dryRun }) {
  const verb = outdated.length > 0 ? 'replace' : 'create';

  if (dryRun) {
    console.log(`      ${chalk.cyan('+')} Would ${verb} webhook in API version ${STRIPE_API_VERSION} ${chalk.yellow('[DRY RUN]')}`);
    console.log(`      ${chalk.dim(redactWebhookUrl(desiredUrl))}`);
    await deleteOutdated({ api, outdated, dryRun });
    return { output: { stripeWebhook: { planned: verb } } };
  }

  const webhook = await api.createWebhookEndpoint(desiredUrl, ENABLED_EVENTS);
  console.log(`      ${chalk.green('✓')} Webhook created in API version ${STRIPE_API_VERSION}: ${chalk.dim(webhook.id)}`);
  console.log(`      ${chalk.dim(redactWebhookUrl(desiredUrl))}`);

  await deleteOutdated({ api, outdated, dryRun });

  return { output: { stripeWebhook: { id: webhook.id, created: true, ...(outdated.length > 0 ? { replaced: outdated.map((wh) => wh.id) } : {}) } } };
}

/**
 * Delete the endpoints at the brand's URL in another API major, or none
 */
async function deleteOutdated({ api, outdated, dryRun }) {
  for (const old of outdated) {
    if (dryRun) {
      console.log(`      ${chalk.cyan('-')} Would delete webhook in API version ${old.api_version || 'none'} ${chalk.dim(`(${old.id})`)} ${chalk.yellow('[DRY RUN]')}`);
      continue;
    }

    await api.deleteWebhookEndpoint(old.id);
    console.log(`      ${chalk.yellow('⚠')} Deleted webhook in API version ${old.api_version || 'none'} ${chalk.dim(`(${old.id})`)}`);
  }
}

/**
 * A Stripe API version's major, the word after the dot ('dahlia'): versions inside
 * one major break nothing
 */
function apiMajor(version) {
  return version?.split('.')[1] || null;
}
