/**
 * The one currency a brand sells in, and what a record's `{ unitAmount, currency }` pair
 * reads as: a text for a person, a decimal for the services that want one. The sums
 * themselves are @omega.js/config's (amounts.js).
 */
const { toDecimal, moneyText } = require('@omega.js/config/amounts');

/**
 * What a brand sells in now: `payment.currency`, whose schema default is dollars.
 *
 * @param {object} [config] - The Omega instance's resolved config
 * @returns {string} An ISO 4217 code in capital letters
 */
function brandCurrency(config) {
  return config?.payment?.currency || 'USD';
}

/**
 * What a stored pair is in. A pair that names no currency counts as US dollars.
 *
 * @param {object} [pair] - `{ unitAmount, currency }`: a payment, a refund, a dispute alert
 * @returns {string} An ISO 4217 code
 */
function currencyOf(pair) {
  return pair?.currency || 'USD';
}

/**
 * A pair as a mail and a log line say it: `$9.99`.
 *
 * @param {object} [pair] - `{ unitAmount, currency }`
 * @returns {string} Empty for a pair that names no amount
 */
function moneyOf(pair) {
  return moneyText(pair?.unitAmount, currencyOf(pair));
}

/**
 * A pair as the ad and mail services take it: 9.99, and 0 for one that names no amount.
 *
 * @param {object} [pair] - `{ unitAmount, currency }`
 * @returns {number}
 */
function decimalOf(pair) {
  return Number(toDecimal(pair?.unitAmount || 0, currencyOf(pair)));
}

/**
 * What went back, as a pair: the payment service's answer, in the currency of the payment it
 * gives back where the service names none.
 *
 * @param {object|null} refundDetails - A provider library's `{ unitAmount, currency, reason }`
 * @param {object} [payment] - The payment that was refunded
 * @returns {{ unitAmount: number|null, currency: string }}
 */
function refundOf(refundDetails, payment) {
  return {
    unitAmount: refundDetails?.unitAmount ?? null,
    currency: refundDetails?.currency || currencyOf(payment),
  };
}

module.exports = { brandCurrency, currencyOf, moneyOf, decimalOf, refundOf };
