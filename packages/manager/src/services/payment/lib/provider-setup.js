/**
 * Interactive payment-provider credential entry: the shared Yes / Skip / Disable
 * gate, then the provider's keys. Public halves (publishable key, client id,
 * site) land in omega.json5, the secret half in the brand .env and the run's env,
 * so the current run goes on with them.
 *
 * A headless or dry run returns false without prompting, and the provider stays
 * unconfigured.
 */
const chalk = require('chalk').default;
const { input } = require('@omega.js/devkit/prompt');
const { serviceInputSpec } = require('../../../config.js');
const { writeBrandConfig } = require('../../../lib/config-write.js');
const { getAtPath, setAtPath } = require('@omega.js/config');
const { confirmSetup } = require('../../../lib/config-flow.js');
const { requestServiceInput } = require('../../../lib/service-input.js');
const { canPrompt } = require('../../../lib/run-gates.js');

// Per provider: the dashboard to open, and the PUBLIC halves that land in
// omega.json5. The secret half's descriptor (name, mint URL, hint) lives once,
// in the REQUIRES registry — never re-spelled here.
const PROVIDERS = {
  stripe: {
    label: 'Stripe',
    url: 'https://dashboard.stripe.com/apikeys',
    instructions: 'Create or switch to the brand\'s Stripe account, then go to Developers → API keys.',
    secret: 'STRIPE_SECRET_KEY',
    fields: [
      {
        message: 'Stripe publishable key (pk_live_... or pk_test_...):',
        validate: (val) => (val?.trim().startsWith('pk_') ? true : 'Must start with pk_live_ or pk_test_'),
        configPath: 'payment.providers.stripe.publishableKey',
      },
    ],
  },
  paypal: {
    label: 'PayPal',
    url: 'https://developer.paypal.com/dashboard/applications',
    instructions: 'Create or open the brand\'s REST API app (live), then copy its credentials.',
    secret: 'PAYPAL_CLIENT_SECRET',
    fields: [
      {
        message: 'PayPal client ID:',
        validate: (val) => (val?.trim() ? true : 'Required'),
        configPath: 'payment.providers.paypal.clientId',
      },
    ],
  },
  chargebee: {
    label: 'Chargebee',
    url: 'https://app.chargebee.com/',
    instructions: 'Open the brand\'s Chargebee site, then go to Settings → API keys.',
    secret: 'CHARGEBEE_API_KEY',
    fields: [
      {
        message: 'Chargebee site (the {site}.chargebee.com subdomain):',
        validate: (val) => (val?.trim() ? true : 'Required'),
        configPath: 'payment.providers.chargebee.site',
      },
    ],
  },
  // The one provider with NO public half: the API key is the entire credential,
  // so `fields` is empty. Its Disable lands on `enabled`, the switch the checkout
  // reads, not on the provider block the siblings turn off.
  coinbase: {
    label: 'Coinbase Commerce',
    url: 'https://commerce.coinbase.com/settings/security',
    instructions: 'Open the brand\'s Coinbase Commerce account, then go to Settings → Security → API keys.',
    secret: 'COINBASE_COMMERCE_API_KEY',
    disablePath: 'payment.providers.coinbase.enabled',
    fields: [],
  },
};

/**
 * Whether the config turns a provider on: its public halves are there, or its own switch
 * says so where it has none. The secret half may be on another machine.
 *
 * @param {Object} brandConfig - Merged brand config
 * @param {string} name - 'stripe' | 'paypal' | 'chargebee' | 'coinbase'
 * @returns {boolean}
 */
function isTurnedOn(brandConfig, name) {
  const { fields, disablePath } = PROVIDERS[name];
  const paths = fields.length > 0 ? fields.map(({ configPath }) => configPath) : [disablePath];

  return paths.every((path) => Boolean(getAtPath(brandConfig, path)));
}

/**
 * Run the credential-entry flow for one provider. Returns true when
 * credentials were landed (config + .env + the run's env), false otherwise.
 *
 * @param {Object} context - Service context (brandConfig, brandRoot, options)
 * @param {string} name - 'stripe' | 'paypal' | 'chargebee' | 'coinbase'
 */
async function providerSetupFlow(context, name) {
  if (!canPrompt(context.options)) {
    return false;
  }

  const provider = PROVIDERS[name];
  // Where Disable lands `false`. The provider BLOCK is the switch for the ones
  // whose public data enables them; a provider carrying its own switch names it
  // (coinbase's `enabled`), so the off state is the one shape the schema
  // declares and every reader already gates on.
  const disablePath = provider.disablePath || `payment.providers.${name}`;

  // The uniform gate — Disable lands `payment.providers.<name>: false`
  const action = await confirmSetup(context, {
    label: provider.label,
    instructions: [provider.instructions, `URL: ${chalk.cyan(provider.url)}`],
    disablePath,
  });
  if (action !== 'yes') {
    return false;
  }

  // The public halves land in omega.json5; the dashboard is opened by the
  // secret ask below (Enter-gated, the house rule) — one page, both keys.
  const configEdits = {};
  for (const field of provider.fields) {
    const value = (await input({ message: field.message, validate: field.validate, env: context.options?.env })).trim();
    configEdits[field.configPath] = value;
    setAtPath(context.brandConfig, field.configPath, value);
  }
  writeBrandConfig(context, configEdits);

  // The secret half through the shared helper — the gate already ran, so it
  // goes straight to the guided paste, the brand .env, and the run's env
  const gate = await requestServiceInput(context, serviceInputSpec('payment', {
    names: [provider.secret],
    label: provider.label,
    gate: false,
  }));

  return gate === null;
}

module.exports = { isTurnedOn, providerSetupFlow };
