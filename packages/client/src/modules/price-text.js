/**
 * How a price reads, in the browser and in a build. A page writes one with
 * `omega.payment.formatPrice()` (payment.js), which answers with `moneyText`. @omega.js/web's
 * pricing composer calls these, and @omega.js/template-kit's `omega_price`, `omega_money` and
 * `omega_currency_sign` filters answer with them. The two that write an amount are
 * @omega.js/config's one copy of each, where the config check writes a price too.
 * Every price takes the English form, whatever the visitor's language.
 */
import { priceText, moneyText } from '@omega.js/config/amounts';

export { priceText, moneyText };

/**
 * What a discount takes off: `20%`, or `€10.00`.
 *
 * @param {object} discount - `{ percent }` or `{ unitAmount }`, never both
 * @param {string} currency - of the price it comes off, an ISO 4217 code
 * @returns {string}
 */
export function discountText(discount, currency) {
  return discount.unitAmount > 0
    ? moneyText(discount.unitAmount, currency)
    : `${discount.percent}%`;
}

/**
 * A currency's sign alone: `€`, `$`, `CHF`.
 *
 * @param {string} currency - an ISO 4217 code, in capital or small letters
 * @returns {string}
 * @throws {Error} on a currency that is no three-letter code
 */
export function currencySign(currency) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency })
    .formatToParts(0)
    .find(({ type }) => type === 'currency')
    .value;
}
