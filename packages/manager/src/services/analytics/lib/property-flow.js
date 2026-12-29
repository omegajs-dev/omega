/**
 * Interactive GA account + property selection/creation (config-landing
 * flow): when analytics.providers.google.propertyId is missing in an
 * interactive run, pick the GA account (create-new opens the provision
 * page), then pick or create the GA4 property via the Admin API — both land
 * in omega.json5 (comment-preserving writeback). An accountId already in
 * config is used as-is without prompting — and when it arrived through the
 * COMPANY layer (company omega.json5 `analytics.providers.google.accountId`,
 * merged under the brand file so an explicit brand value always wins), the
 * flow says so with a dim note instead of silently proceeding. The
 * interactive picker stays the fallback when nothing is configured anywhere.
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { resolveConfigValue } = require('../../../lib/config-flow.js');
const { brandTitle } = require('../../../lib/target-titles.js');

const CREATE_ACCOUNT_URL = 'https://analytics.google.com/analytics/web/#/provision/create';

/**
 * Resolve (or interactively land) the GA4 property id.
 *
 * @param {Object} context - Service context
 * @param {Object} api - GoogleAnalyticsAPI client
 * @returns {Promise<string|null>} - propertyId, or null when skipped or refused
 */
async function resolveGoogleProperty(context, api) {
  // When the account flow just ran (and the user said Yes), the property
  // selection rides that gate instead of asking "Set up now?" twice
  const configuredAccountId = context.brandConfig.analytics?.providers?.google?.accountId;
  const accountPreConfigured = Boolean(configuredAccountId);

  // Company-default GA account: a company-managed brand
  // inherits the company's accountId through the merge chain — note the
  // provenance instead of prompting (an explicit brand-level accountId
  // wins in the merge before this ever runs)
  const companyAccountId = context.companyConfig?.analytics?.providers?.google?.accountId;
  if (configuredAccountId && companyAccountId && configuredAccountId === companyAccountId) {
    console.log(`    ${chalk.dim(`→ Google Analytics account ${configuredAccountId}: defaulting to company account`)}`);
  }

  let saveAccount = null;
  const accountId = await resolveConfigValue(context, {
    path: 'analytics.providers.google.accountId',
    label: 'Google Analytics account',
    holdSave: (save) => { saveAccount = save; },
    choices: () => api.listAccounts(),
    getName: (account) => `${account.displayName} (${account.name.replace('accounts/', '')})`,
    getValue: (account) => account.name.replace('accounts/', ''),
    createNew: { label: 'account', url: CREATE_ACCOUNT_URL, refreshChoices: true },
  });

  if (!accountId) {
    return null;
  }

  let refused = false;
  try {
    return await resolveConfigValue(context, {
      path: 'analytics.providers.google.propertyId',
      label: 'GA4 property',
      gate: accountPreConfigured,
      choices: () => api.listProperties(accountId),
      getName: (property) => `${property.displayName} (${property.name.replace('properties/', '')})`,
      getValue: (property) => property.name.replace('properties/', ''),
      createNew: {
        label: 'property',
        handler: async () => {
          const made = await createProperty(context, api, accountId);
          refused = !made;
          return made && made.answer;
        },
      },
    });
  } finally {
    // An account that refused its property is asked for again, so it is not saved
    if (!refused) saveAccount?.();
  }
}

/**
 * Make the brand's GA4 property, which reports in what the brand sells in unless its own
 * setting names another currency.
 *
 * @param {Object} context - Service context
 * @param {Object} api - GoogleAnalyticsAPI client
 * @param {string} accountId - The account it is made in
 * @returns {Promise<{ answer: string }|null>} - Its id, or null when Google refused it
 */
function createProperty(context, api, accountId) {
  const { brand, analytics, payment } = context.brandConfig;
  const { timeZone, currency } = analytics?.providers?.google || {};
  const currencyCode = currency ?? payment?.currency;
  const displayName = brandTitle(brand);

  return change(context, {
    what: `create the GA4 property "${displayName}" in the account ${accountId}`,
    write: async () => {
      const property = await api.createProperty(accountId, { displayName, timeZone, currencyCode });
      return property.name.replace('properties/', '');
    },
  });
}

module.exports = { resolveGoogleProperty };
