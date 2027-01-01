/**
 * Payment Config Library
 *
 * What the framework's own pages ask of the payment config beside `omega.payment`: the
 * services behind the checkout's buttons, and the currency a person's plan is billed in.
 * The build hands a page the config, so nothing is fetched at runtime.
 */

import omega from '@omega.js/web/runtime';

// Get payment providers
export function getProviders() {
  return omega.config.payment.providers;
}

// The provider capability table the build bakes beside the providers: which
// product types each provider sells and whether it takes a $0 charge. A payment
// config without it was not baked by the build, so there is nothing to fall back to.
export function getCapabilities() {
  const { capabilities } = omega.config.payment;

  if (!capabilities) {
    throw new Error('payment.capabilities is missing from the build config: the checkout cannot tell which provider sells what');
  }

  return capabilities;
}

/**
 * The currency an account's plan is billed in, the brand's for a record that names none.
 * A plan keeps the one it was bought in, whatever the brand sells in by now.
 *
 * @param {object} subscription - the account's `subscription`
 * @returns {string} an ISO 4217 code
 */
export function billedCurrency(subscription) {
  return subscription.payment?.currency || omega.payment.currency;
}

/**
 * Whether an account's plan is billed in what the brand sells in today. One that is not
 * can neither move to another plan nor take a flat offer.
 *
 * @param {object} subscription - the account's `subscription`
 * @returns {boolean}
 */
export function isBrandCurrency(subscription) {
  return billedCurrency(subscription) === omega.payment.currency;
}
