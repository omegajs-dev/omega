/**
 * Payment service: reconciles the brand's Stripe, PayPal and Chargebee to
 * payment.products, and asks for the Coinbase Commerce key.
 *
 * A provider with missing credentials is asked for (lib/provider-setup.js), else
 * skipped per operation with a dim note; the service only skips when NO provider
 * is configured.
 *
 * --provider=stripe|paypal|chargebee|coinbase narrows the run to one provider.
 * Operations, keys and gotchas: docs/manager/payment.md.
 */
const chalk = require('chalk').default;
const { paymentProvider, takesCurrency } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');

const { serviceInputSpec } = require('../../config.js');
const { createServiceRunner } = require('../../lib/service-runner.js');
const { requestServiceInput } = require('../../lib/service-input.js');
const { StripeAPI } = require('./lib/stripe-api.js');
const { PayPalAPI } = require('./lib/paypal-api.js');
const { ChargebeeAPI } = require('./lib/chargebee-api.js');
const { paidProducts } = require('./lib/payment-utils.js');
const { isTurnedOn, providerSetupFlow } = require('./lib/provider-setup.js');

const PROVIDERS = ['paypal', 'stripe', 'chargebee', 'coinbase'];

/**
 * What stops the service: a currency that a provider the config turns on cannot take, whatever
 * `--provider` narrows the run to and whichever keys this machine holds.
 *
 * @param {Object} brandConfig - Merged brand config
 * @returns {string|null} The provider, the currency and the two ways out, null when each takes it
 */
function currencyRefusal(brandConfig) {
  const { currency } = brandConfig.payment;
  const id = PROVIDERS.find((provider) => isTurnedOn(brandConfig, provider) && !takesCurrency(provider, currency));
  if (!id) return null;

  const { name } = paymentProvider(id);
  return `${name} takes no ${currency}, and payment.currency says ${currency}. Nothing was made at any payment service. `
    + `Choose another currency, or turn ${name} off with payment.providers.${id}: false`;
}

module.exports.run = createServiceRunner({
  serviceDir: __dirname,
  enabled: SERVICE_SWITCHES.payment,
  setup: async (context) => {
    const payment = context.brandConfig.payment || {};

    const url = (context.brandConfig.brand?.url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (!url) {
      return { skip: true, reason: 'no brand.url configured' };
    }

    if (paidProducts(context.brandConfig).length === 0) {
      return { skip: true, reason: 'no paid products in payment.products' };
    }

    const providerFilter = context.options?.provider || null;
    if (providerFilter && !PROVIDERS.includes(providerFilter)) {
      return { skip: true, reason: `unknown --provider "${providerFilter}" (paypal | stripe | chargebee | coinbase)` };
    }
    const wanted = (name) => !providerFilter || providerFilter === name;

    // Read again after each ask: the setup flow lands the keys in the in-memory
    // config and the run's env. An unconfigured provider stays null, and its
    // operations print a dim note. An injected test client never triggers the ask.
    const providers = () => context.brandConfig.payment.providers || {};
    const { env = process.env } = context.options || {};

    let stripeApi = null;
    if (wanted('stripe') && providers().stripe !== false) {
      if (!context.stripeApi && (!env.STRIPE_SECRET_KEY || !providers().stripe?.publishableKey)) {
        await providerSetupFlow(context, 'stripe');
      }
      if (providers().stripe !== false) {
        stripeApi = context.stripeApi
          || (env.STRIPE_SECRET_KEY ? new StripeAPI(env.STRIPE_SECRET_KEY) : null);
      }
    }

    let paypalApi = null;
    if (wanted('paypal') && providers().paypal !== false) {
      if (!context.paypalApi && (!providers().paypal?.clientId || !env.PAYPAL_CLIENT_SECRET)) {
        await providerSetupFlow(context, 'paypal');
      }
      const clientId = providers().paypal !== false ? providers().paypal?.clientId : null;
      paypalApi = context.paypalApi
        || (clientId && env.PAYPAL_CLIENT_SECRET ? new PayPalAPI(clientId, env.PAYPAL_CLIENT_SECRET) : null);
    }

    let chargebeeApi = null;
    if (wanted('chargebee') && providers().chargebee !== false) {
      if (!context.chargebeeApi && (!providers().chargebee?.site || !env.CHARGEBEE_API_KEY)) {
        await providerSetupFlow(context, 'chargebee');
      }
      const site = providers().chargebee !== false ? providers().chargebee?.site : null;
      chargebeeApi = context.chargebeeApi
        || (site && env.CHARGEBEE_API_KEY ? new ChargebeeAPI(site, env.CHARGEBEE_API_KEY) : null);
    }

    // Coinbase Commerce has NO operations: no product catalog, and no API for its
    // webhook. Asking for the key is all there is, and nothing below reads it.
    // Gated on `enabled`, the whole switch of a provider with no public half: a
    // brand that never turned crypto on is never asked.
    if (wanted('coinbase') && providers().coinbase?.enabled === true && !env.COINBASE_COMMERCE_API_KEY) {
      await providerSetupFlow(context, 'coinbase');
    }

    if (!stripeApi && !paypalApi && !chargebeeApi) {
      return {
        skip: true,
        reason: providerFilter === 'coinbase'
          // Asked for above and that is all there is: crypto reconciles nothing
          ? 'coinbase has nothing to reconcile: Coinbase Commerce has no product catalog and no webhook API; its key is the whole surface'
          : providerFilter
            ? `provider "${providerFilter}" not configured`
            : 'no payment provider configured (STRIPE_SECRET_KEY, paypal.clientId + PAYPAL_CLIENT_SECRET, or chargebee.site + CHARGEBEE_API_KEY)',
      };
    }

    // Asked of every provider before anything is made at one: a currency that one of them
    // lacks would leave the brand selling at one and failing at another
    const refusal = currencyRefusal(context.brandConfig);
    if (refusal) {
      console.log(`    ${chalk.red('✗')} ${refusal}`);
      return { status: 'error', error: refusal };
    }

    // The webhook key is OMEGA's OWN: the shared helper mints it in
    // place when this service runs before the workspace one did, so every
    // webhook operation below can read it unconditionally.
    const gate = await requestServiceInput(context, serviceInputSpec('payment', { names: ['OMEGA_WEBHOOK_KEY'] }));
    if (gate) return gate;

    // Stripe account ID → state (dashboard deep-links for the radar/disputes
    // guidance; omega-manager's bookmark service reads it too). Non-fatal.
    let serviceData;
    if (stripeApi) {
      try {
        const account = await stripeApi.getAccount();
        serviceData = { stripeAccountId: account.id };
      } catch {
        // Deep-links fall back to the account-less dashboard URLs
      }
    }

    // Narrow operations to the filtered provider (operation names are prefixed)
    let operations;
    if (providerFilter) {
      operations = context.operations.filter((op) => op.name.startsWith(providerFilter));
    }

    return {
      stripeApi,
      paypalApi,
      chargebeeApi,
      domain: url,
      serviceData,
      operations,
    };
  },
});
