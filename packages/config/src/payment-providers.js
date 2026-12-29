/**
 * payment-providers.js: one capability descriptor per payment provider. Both
 * halves of a checkout act on it: the backend reads it through its provider
 * registry (libraries/payment/providers/index.js), and clientConfig() bakes it
 * into the browser config as `payment.capabilities` for the checkout buttons.
 * It lives here because this is the one package both surfaces reach.
 *
 * couponsHostedByProvider: the provider's page applies the coupon, else this
 * framework computes the discounted price and sends it.
 * currencies: the ones it takes, `null` for every one omega sells in.
 */

const { deepFreeze } = require('./deep-freeze.js');
const { SUBSCRIPTION_CADENCES } = require('./payment-cadences.js');

// The one Stripe API version every client omega builds asks for, and every webhook
// endpoint the manager creates names: the installed library's own version
const STRIPE_API_VERSION = '2026-08-26.dahlia';

// A Chargebee price made in dollars keeps the id and the name it always had, with no currency in them
const UNNAMED_CURRENCY = 'USD';

const PAYMENT_PROVIDERS = deepFreeze({
  stripe: {
    id: 'stripe',
    name: 'Stripe',
    acceptsZeroCharge: true,
    refundable: true,
    couponsHostedByProvider: true,
    subscriptions: true,
    oneTime: true,
    trials: true,
    currencies: null,
  },
  chargebee: {
    id: 'chargebee',
    name: 'Chargebee',
    acceptsZeroCharge: true,
    refundable: true,
    couponsHostedByProvider: true,
    subscriptions: true,
    oneTime: true,
    trials: true,
    currencies: null,
  },
  paypal: {
    id: 'paypal',
    name: 'PayPal',
    acceptsZeroCharge: false,
    refundable: true,
    couponsHostedByProvider: false,
    subscriptions: true,
    oneTime: true,
    trials: true,
    // Its own list without the forint and the Taiwan dollar, which it takes no cents of
    // where Stripe and Chargebee count two digits
    currencies: [
      'AUD', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'ILS',
      'JPY', 'MXN', 'MYR', 'NOK', 'NZD', 'PHP', 'PLN', 'SEK', 'SGD', 'THB', 'USD',
    ],
  },
  coinbase: {
    id: 'coinbase',
    name: 'Coinbase Commerce',
    acceptsZeroCharge: false,
    refundable: false,
    couponsHostedByProvider: false,
    subscriptions: false,
    oneTime: true,
    trials: false,
    currencies: null,
  },
  // The emulator's fixture provider: every capability on, so no test is ever
  // limited by the provider it runs through
  test: {
    id: 'test',
    name: 'Test',
    acceptsZeroCharge: true,
    refundable: true,
    couponsHostedByProvider: true,
    subscriptions: true,
    oneTime: true,
    trials: true,
    currencies: null,
  },
});

/**
 * The descriptor for a provider id, or null when no provider has that id.
 * An own-property read: the id often arrives on a request, and an inherited
 * name like `constructor` is never a provider.
 *
 * @param {string} id - The provider id (`stripe`, `paypal`, …)
 * @returns {object|null}
 */
function paymentProvider(id) {
  return Object.hasOwn(PAYMENT_PROVIDERS, id) ? PAYMENT_PROVIDERS[id] : null;
}

/**
 * Whether a payment provider takes a currency omega sells in.
 *
 * @param {string} provider - The provider id (`stripe`, `paypal`, …)
 * @param {string} currency - An ISO 4217 code in capital letters
 * @returns {boolean}
 */
function takesCurrency(provider, currency) {
  const { currencies } = PAYMENT_PROVIDERS[provider];

  return currencies === null || currencies.includes(currency);
}

/**
 * The id omega gives an item's price at Chargebee, which keeps one for each cadence and
 * currency: `<itemId>-monthly` in US dollars, `<itemId>-monthly-eur` in euros.
 *
 * @param {string} itemId - The Chargebee item the price belongs to
 * @param {string} frequency - One of SUBSCRIPTION_CADENCES
 * @param {string} currency - An ISO 4217 code in capital letters
 * @returns {string}
 */
function chargebeeItemPriceId(itemId, frequency, currency) {
  const suffix = currency === UNNAMED_CURRENCY ? '' : `-${currency.toLowerCase()}`;

  return `${itemId}-${frequency}${suffix}`;
}

/**
 * The cadence in an id chargebeeItemPriceId() made, whatever its currency.
 *
 * @param {string} id - The Chargebee item price id
 * @returns {string|null} One of SUBSCRIPTION_CADENCES, null for an id somebody else made
 */
function cadenceOfItemPrice(id) {
  const [, cadence] = /-([a-z]+)(?:-[a-z]{3})?$/.exec(id) ?? [];

  return SUBSCRIPTION_CADENCES.includes(cadence) ? cadence : null;
}

module.exports = {
  PAYMENT_PROVIDERS,
  paymentProvider,
  takesCurrency,
  UNNAMED_CURRENCY,
  chargebeeItemPriceId,
  cadenceOfItemPrice,
  STRIPE_API_VERSION,
};
