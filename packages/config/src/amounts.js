/**
 * amounts.js: the one home of a sum of money. In the config, the database and the code it
 * is a `unitAmount`, a whole number in the smallest unit of its currency: 999 for $9.99,
 * 1000 for 1,000 yen. It becomes a decimal only for a service that wants one, and a text
 * only for a person, and both are worked out here.
 * The backend, the manager and the build read this file, and a browser reads it through
 * @omega.js/client's `amounts.js` and `price-text.js`.
 */

// The currencies whose smallest unit is the whole one, as Stripe lists them. The
// computer's own list is no source: it takes the forint's and the Colombian peso's cents.
const CURRENCIES_WITHOUT_CENTS = Object.freeze([
  'BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
]);

/**
 * How many digits a currency has behind the point.
 * @param {string} currency - an ISO 4217 code, in capital or small letters
 * @returns {number} 0 or 2
 * @throws {Error} on a currency that is no three-letter code
 */
function currencyDigits(currency) {
  if (!/^[a-z]{3}$/i.test(currency)) {
    throw new Error(`"${currency}" is no currency: write its three letters, such as USD`);
  }

  return CURRENCIES_WITHOUT_CENTS.includes(currency.toUpperCase()) ? 0 : 2;
}

/**
 * A decimal as a whole number in the smallest unit: 9.99 and '9.99' are 999 in USD. It is
 * read digit by digit, so nothing is rounded.
 * @param {number|string} decimal
 * @param {string} currency - an ISO 4217 code, in capital or small letters
 * @returns {number}
 * @throws {Error} on anything that is no number, or has more digits than the currency
 */
function toUnitAmount(decimal, currency) {
  const digits = currencyDigits(currency);
  const [, whole, part = ''] = /^(-?\d+)(?:\.(\d*?)0*)?$/.exec(decimal) ?? [];

  if (whole === undefined || part.length > digits) {
    throw new Error(`"${decimal}" is no amount in ${currency}`);
  }

  return Number(whole + part.padEnd(digits, '0'));
}

/**
 * A whole number in the smallest unit as the text a service with decimals wants: 999 is
 * '9.99' in USD, and 1000 is '1000' in JPY.
 * @param {number} unitAmount
 * @param {string} currency - an ISO 4217 code, in capital or small letters
 * @returns {string}
 * @throws {Error} on a part of a unit
 */
function toDecimal(unitAmount, currency) {
  const digits = currencyDigits(currency);

  if (!Number.isInteger(unitAmount)) {
    throw new Error(`${unitAmount} is no whole number of ${currency}`);
  }

  return (unitAmount / 10 ** digits).toFixed(digits);
}

/**
 * What a discount code leaves of an amount, half a cent rounded up: the one sum behind the
 * checkout page and the charge.
 * @param {number} unitAmount
 * @param {{ percent?: number, unitAmount?: number, valid?: boolean }|null} [discount] - one of
 *   the two shapes; `valid: false` takes nothing off
 * @returns {number} never below 0
 */
function afterDiscount(unitAmount, discount) {
  if (!discount || discount.valid === false) {
    return unitAmount;
  }

  const left = discount.percent
    ? Math.round((unitAmount * (100 - discount.percent)) / 100)
    : unitAmount - (discount.unitAmount || 0);

  return Math.max(0, left);
}

// An amount in the English form, empty for anything but a number. `isShort` leaves the
// cents out of a whole amount.
function amountText(unitAmount, currency, format, isShort) {
  if (!Number.isFinite(unitAmount)) {
    return '';
  }

  const digits = currencyDigits(currency);
  const isWhole = unitAmount % 10 ** digits === 0;

  return new Intl.NumberFormat('en-US', {
    ...format,
    minimumFractionDigits: isShort && isWhole ? 0 : digits,
    maximumFractionDigits: digits,
  }).format(toDecimal(unitAmount, currency));
}

/**
 * An amount with no sign, for a card that draws the sign in a part of its own:
 * `7.50`, `10`, `1,990`.
 *
 * @param {number} unitAmount
 * @param {string} currency - an ISO 4217 code, in capital or small letters
 * @returns {string} empty for anything but a number
 * @throws {Error} on a part of a unit, or a currency that is no three-letter code
 */
function priceText(unitAmount, currency) {
  return amountText(unitAmount, currency, {}, true);
}

/**
 * An amount with its currency's sign: `€10.00`, and `€10` in the short form.
 *
 * @param {number} unitAmount
 * @param {string} currency - an ISO 4217 code, in capital or small letters
 * @param {object} [options]
 * @param {boolean} [options.isShort] - leave the cents out of a whole amount, as a price card does
 * @returns {string} empty for anything but a number
 * @throws {Error} on a part of a unit, or a currency that is no three-letter code
 */
function moneyText(unitAmount, currency, { isShort = false } = {}) {
  return amountText(unitAmount, currency, { style: 'currency', currency }, isShort);
}

module.exports = { currencyDigits, toUnitAmount, toDecimal, afterDiscount, priceText, moneyText };
