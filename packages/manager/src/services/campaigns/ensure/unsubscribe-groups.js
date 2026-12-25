/**
 * Ensure the SendGrid unsubscribe groups (ASM) @omega.js/backend sends through
 * exist, and land their ids in config.
 *
 * The KEYS come from @omega.js/backend, whose send path names a group by key; the
 * recipient-facing names live HERE. Groups are matched by NAME, never by id: ids
 * are per SendGrid ACCOUNT, so brands sharing one land the same ids. The backend
 * reads them from config and fails loudly at send time when one is missing.
 */
const chalk = require('chalk').default;
const { BACKEND_GROUP_KEYS } = require('../../../lib/backend-marketing.js');
const { change } = require('../../../lib/change.js');
const { writeBrandConfig } = require('../../../lib/config-write.js');

// The recipient-facing group name + description, one row per @omega.js/backend
// group key. Brand-neutral on purpose: the NAME is the match key, so two
// brands on one SendGrid account resolve the same group instead of each
// creating their own.
const GROUP_DEFINITIONS = {
  orders: {
    name: 'OMEGA - Order Updates',
    description: 'Receipts, renewals, refunds, and changes to your plan.',
  },
  hello: {
    name: 'OMEGA - Onboarding',
    description: 'Welcome emails and getting-started tips for your first weeks.',
  },
  account: {
    name: 'OMEGA - Account',
    description: 'Account actions you asked for: deletions, data requests, and confirmations.',
  },
  marketing: {
    name: 'OMEGA - Marketing & Promotions',
    description: 'Offers, discounts, product news, and reminders.',
  },
  security: {
    name: 'OMEGA - Security',
    description: 'Password resets, sign-in codes, and security alerts.',
  },
  newsletter: {
    name: 'OMEGA - Newsletter',
    description: 'The regular newsletter: feature announcements and industry news.',
  },
  internal: {
    name: 'OMEGA - Internal Alerts',
    description: 'Operational alerts sent to the team.',
  },
};

module.exports = async function ensureUnsubscribeGroups(context) {
  const { sendgridApi: api } = context;

  // A key @omega.js/backend added without a row here would send through a group
  // this service never provisions: loud, at the top, not at send time.
  const undefinedKeys = BACKEND_GROUP_KEYS.filter((key) => !GROUP_DEFINITIONS[key]);
  if (undefinedKeys.length > 0) {
    throw new Error(`@omega.js/backend group key(s) with no name+description row here: ${undefinedKeys.join(', ')}`);
  }

  const existing = await api.getUnsubscribeGroups();
  const groups = Object.fromEntries(BACKEND_GROUP_KEYS.map((key) => [
    key,
    existing.find((group) => group.name === GROUP_DEFINITIONS[key].name),
  ]));

  const missing = BACKEND_GROUP_KEYS.filter((key) => !groups[key]);
  if (missing.length === 0) {
    console.log(`      ${chalk.green('✓')} All ${BACKEND_GROUP_KEYS.length} unsubscribe groups exist`);
  }

  for (const key of missing) {
    const { name, description } = GROUP_DEFINITIONS[key];
    const made = await change(context, {
      what: `create the unsubscribe group "${name}"`,
      write: () => api.createUnsubscribeGroup(name, description),
    });
    if (made) groups[key] = made.answer;
  }

  // One that was not made holds back none of the other ids. Already-equal ids are
  // skipped by the editor, so a converged brand leaves omega.json5 byte-identical.
  writeBrandConfig(context, Object.fromEntries(
    BACKEND_GROUP_KEYS.filter((key) => groups[key])
      .map((key) => [`marketing.campaigns.providers.sendgrid.groups.${key}`, groups[key].id]),
  ));
};

module.exports.GROUP_DEFINITIONS = GROUP_DEFINITIONS;
