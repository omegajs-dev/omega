/**
 * Ensure the account-global SendGrid Event Webhook points at the parent
 * @omega.js/backend's forwarder with the consent-pipeline events enabled.
 *
 * SendGrid supports ONE Event Webhook per account, so it targets the parent
 * brand, the RESOLVED `company.url` (this brand's own when it names no company),
 * and the parent fans events out to each brand. Only the consent toggles are
 * managed: the tracking ones (open, click, delivered) are not ours to touch.
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { FORWARD_PATH, resolveParentHost } = require('../../../lib/company-webhook.js');
const { requireGeneratedKey } = require('../../../lib/env-secret.js');
const { hidingKey } = require('../../../lib/webhook-key.js');

// The consent-pipeline events @omega.js/backend must receive
const DESIRED_TOGGLES = {
  bounce: true,
  dropped: true,
  spam_report: true,
  unsubscribe: true,
  group_unsubscribe: true,
};

module.exports = async function ensureEventWebhook(context) {
  const { sendgridApi: api, options = {} } = context;
  const { env = process.env } = options;

  // The opt-out, the no-parent refusal and the parent's API address are the
  // shared helper's: the newsletter service's webhook answers them identically.
  const parent = resolveParentHost(context, 'Event Webhook');
  if (parent.skip) {
    return;
  }

  const key = requireGeneratedKey(env, 'OMEGA_WEBHOOK_KEY', 'campaigns');
  const address = `${parent.parentApi}${FORWARD_PATH}`;
  const desired = { url: `${address}?provider=sendgrid&key=${key}`, enabled: true, ...DESIRED_TOGGLES };

  const current = await api.getEventWebhookSettings();
  const patch = Object.fromEntries(Object.entries(desired).filter(([setting, value]) => current[setting] !== value));

  if (Object.keys(patch).length === 0) {
    console.log(`      ${chalk.green('✓')} Event Webhook up to date`);
    console.log(`      ${chalk.dim('→')} ${chalk.dim(address)}`);
    return;
  }

  await change(context, {
    what: `set ${Object.keys(patch).join(', ')} of the Event Webhook at ${address}`,
    write: () => hidingKey(desired.url, () => api.updateEventWebhookSettings(patch)),
  });
};
