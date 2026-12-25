/**
 * Ensure the publication's webhook delivers subscription events to the parent
 * @omega.js/backend's forwarder. Publications can be shared across sibling
 * brands, so it points at the parent (the RESOLVED `company.url`, this brand's
 * own when it names no company), which fans each event out.
 *
 * Match order: the managed description, then the exact URL, then the first
 * webhook on the forwarder route with `provider=beehiiv`, any host. A webhook
 * on any other path is never touched. Drift in url/event_types/enabled/
 * description is patched with the minimum diff.
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { FORWARD_PATH, resolveParentHost } = require('../../../lib/company-webhook.js');
const { requireGeneratedKey } = require('../../../lib/env-secret.js');
const { hidingKey } = require('../../../lib/webhook-key.js');

// Subscription events @omega.js/backend's consent pipeline consumes (they flip
// consent.marketing.status to 'revoked' and propagate the unsub to SendGrid)
const DESIRED_EVENT_TYPES = [
  'subscription.unsubscribed',
  'subscription.deleted',
  'subscription.paused',
];

const WEBHOOK_DESCRIPTION = '@omega.js/backend consent pipeline (managed by OMEGA: do not edit manually)';

/**
 * Whether `webhook` points at a parent's forwarder for Beehiiv, on any host:
 * its URL path ends in `FORWARD_PATH` and its `provider` query value is `beehiiv`.
 * @param {{ url?: string }} webhook - One webhook as Beehiiv lists it.
 * @returns {boolean}
 */
function isForwarder(webhook) {
  if (typeof webhook.url !== 'string' || !URL.canParse(webhook.url)) {
    return false;
  }
  const url = new URL(webhook.url);
  return url.pathname.endsWith(FORWARD_PATH) && url.searchParams.get('provider') === 'beehiiv';
}

module.exports = async function ensureWebhook(context) {
  const { beehiivApi: api, serviceData, options = {} } = context;
  const { env = process.env } = options;

  const publicationId = serviceData.publicationId;
  if (!publicationId) {
    console.log(chalk.dim('      ⊘ No publication yet: nothing to configure a webhook on'));
    return;
  }

  // The opt-out, the no-parent refusal and the parent's API address are the
  // shared helper's: the campaigns service's Event Webhook answers them identically.
  const parent = resolveParentHost(context, 'webhook');
  if (parent.skip) {
    return;
  }

  const key = requireGeneratedKey(env, 'OMEGA_WEBHOOK_KEY', 'newsletter');
  const address = `${parent.parentApi}${FORWARD_PATH}`;
  const desiredUrl = `${address}?provider=beehiiv&key=${key}`;

  const webhooks = await api.listWebhooks(publicationId);

  // The managed description survives a parent move, the exact URL a reworded
  // description, and the forwarder route both at once
  const existing = webhooks.find((wh) => wh.description === WEBHOOK_DESCRIPTION)
    || webhooks.find((wh) => wh.url === desiredUrl)
    || webhooks.find(isForwarder);

  const patch = {};
  if (existing) {
    if (existing.url !== desiredUrl) {
      patch.url = desiredUrl;
    }
    const currentEvents = new Set(existing.event_types || []);
    const eventsMatch = DESIRED_EVENT_TYPES.every((e) => currentEvents.has(e))
      && (existing.event_types || []).every((e) => DESIRED_EVENT_TYPES.includes(e));
    if (!eventsMatch) {
      patch.event_types = DESIRED_EVENT_TYPES;
    }
    if (existing.enabled === false) {
      patch.enabled = true;
    }
    if (existing.description !== WEBHOOK_DESCRIPTION) {
      patch.description = WEBHOOK_DESCRIPTION;
    }

    if (Object.keys(patch).length === 0) {
      console.log(`      ${chalk.green('✓')} Webhook up to date ${chalk.dim(`(${existing.id})`)}`);
      return;
    }
  }

  await change(context, {
    what: existing
      ? `set ${Object.keys(patch).join(', ')} of the webhook at ${address}`
      : `create the webhook at ${address}`,
    write: () => hidingKey(desiredUrl, () => (existing
      ? api.updateWebhook(publicationId, existing.id, patch)
      : api.createWebhook(publicationId, {
        url: desiredUrl,
        event_types: DESIRED_EVENT_TYPES,
        description: WEBHOOK_DESCRIPTION,
      }))),
  });
};
