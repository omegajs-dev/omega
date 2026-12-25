/**
 * Ensure the Stripe account's business profile matches brand config
 * (name, url, support email, support url).
 *
 * Stripe lets no key change an account's own profile, so a refusal waits for the owner:
 * the Dashboard, or payment.providers.stripe.updateAccountInfo = false. With no
 * brand.contact.email a brand on a default Pages host has no support address, and the
 * step skips with that reason.
 */
const chalk = require('chalk').default;
const { defaultAddressReason } = require('@omega.js/config');
const { change, firstLine } = require('../../../lib/change.js');
const { isRefused } = require('../../../lib/refused.js');

const DASHBOARD_URL = 'https://dashboard.stripe.com/settings/account';

/**
 * Build desired account settings from brand config
 */
function buildDesiredAccount(brandConfig) {
  const domain = brandConfig.brand.url.replace(/^https?:\/\//, '');

  return {
    business_profile: {
      name: brandConfig.brand.name,
      url: brandConfig.brand.url,
      support_email: brandConfig.brand.contact?.email || `support@${domain}`,
      support_url: brandConfig.brand.url,
    },
  };
}

/**
 * Diff current account against desired and return updates
 */
function getAccountUpdates(account, desired) {
  const bp = account.business_profile || {};
  const desiredBp = desired.business_profile;

  const bpUpdates = {};
  for (const key of ['name', 'url', 'support_email', 'support_url']) {
    if (bp[key] !== desiredBp[key]) {
      bpUpdates[key] = desiredBp[key];
    }
  }

  return Object.keys(bpUpdates).length > 0 ? { business_profile: bpUpdates } : null;
}

/**
 * What the owner does after Stripe says no to the update. No answer (an error with no status), a
 * fault at Stripe and "too many requests" are no such no, and stay failures.
 *
 * @param {Error} error
 * @returns {string|undefined}
 */
function ownerMustAct(error) {
  return isRefused(error.statusCode) && error.type !== 'StripeRateLimitError'
    ? `change the profile in the Stripe Dashboard (${DASHBOARD_URL}), or turn this step off with payment.providers.stripe.updateAccountInfo: false. Stripe says: ${firstLine(error)}`
    : undefined;
}

module.exports = async function ensureStripeAccount(context) {
  const { brandConfig, stripeApi: api } = context;

  if (!api) {
    console.log(`      ${chalk.dim('⊘ Stripe not configured')}`);
    return;
  }

  if (brandConfig.payment?.providers?.stripe?.updateAccountInfo === false) {
    console.log(`      ${chalk.dim('⊘ Account updates disabled (updateAccountInfo = false)')}`);
    return;
  }

  const pagesReason = brandConfig.brand.contact?.email ? null : defaultAddressReason(brandConfig.brand.url);
  if (pagesReason) {
    console.log(`      ${chalk.dim(`⊘ ${pagesReason}`)}`);
    return { output: { stripeAccount: { reason: pagesReason } } };
  }

  // === READ ===
  let account;
  try {
    account = await api.getAccount();
  } catch (error) {
    console.log(`      ${chalk.yellow('⚠')} Could not read account${chalk.dim(`: ${error.message}`)}`);
    return { status: 'warned', reason: 'could not read the Stripe account', output: { stripeAccount: { error: error.message } } };
  }

  // === COMPARE ===
  const updates = getAccountUpdates(account, buildDesiredAccount(brandConfig));
  if (!updates) {
    console.log(`      ${chalk.green('✓')} Account settings up to date`);
    return;
  }

  for (const [key, value] of Object.entries(updates.business_profile)) {
    const current = account.business_profile?.[key] || '(none)';
    console.log(`      ${key}: "${current}" ${chalk.dim('→')} "${chalk.cyan(value)}"`);
  }

  // === CHANGE ===
  await change(context, {
    what: `correct ${Object.keys(updates.business_profile).join(', ')} of the Stripe account's profile`,
    write: () => api.updateAccount(account.id, updates),
    known: ownerMustAct,
  });
};
