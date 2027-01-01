/**
 * payment: the brand's prices and plans, as every page holds them in its config.
 *
 *   omega.payment.currency                        what the brand sells in, an ISO 4217 code
 *   omega.payment.products                        everything it sells, hidden and archived too
 *   omega.payment.product('pro')                  one of them
 *   omega.payment.unitAmount(product, 'monthly')  one price of it, as a whole number
 *   omega.payment.formatPrice(999)                a price as a person reads it, `$9.99`
 */

import { moneyText } from './price-text.js';

// The client's defaults fill the section as the page starts, so without it the page has not
// started. A currency guessed here would be wrong for a brand that sells in another
function sectionOf({ config }) {
  if (!config.payment) {
    throw new Error('omega.payment: this page has not started, so wait for omega.ready first');
  }

  return config.payment;
}

/** `omega.payment`, one for each page. */
class Payment {
  constructor(omega) {
    this.omega = omega;
  }

  get currency() {
    return sectionOf(this.omega).currency;
  }

  get products() {
    // A brand clears its company's list with a `null`
    return sectionOf(this.omega).products || [];
  }

  /**
   * One product the brand sells.
   * @param {string} id
   * @returns {object|null} null for an id nobody sells
   */
  product(id) {
    return this.products.find((product) => product.id === id) || null;
  }

  /**
   * One price of a product. The config check settles its shape, so a missing price is a caller
   * asking for one the product does not sell, never a free one.
   * @param {object} product
   * @param {string} key - a cadence, or `once` for a one-time product
   * @returns {number} a whole number in the smallest unit of the brand's currency, 0 included
   * @throws {Error} when the product has no such price
   */
  unitAmount(product, key) {
    const unitAmount = product.unitAmount?.[key];

    if (typeof unitAmount !== 'number') {
      throw new Error(`Product "${product.id}" has no "${key}" price`);
    }

    return unitAmount;
  }

  /**
   * A price as text: `€10.00`, and `€10` in the short form.
   * @param {number} unitAmount - a whole number in the smallest unit of its currency
   * @param {object} [options]
   * @param {string|null} [options.currency] - of a past order, a refund or a plan somebody has;
   *   the brand's own when there is none
   * @param {boolean} [options.isShort] - leave the cents out of a whole amount
   * @returns {string} empty for anything but a number
   * @throws {Error} on a part of a unit, or a currency that is no three-letter code
   */
  formatPrice(unitAmount, { currency, isShort } = {}) {
    return moneyText(unitAmount, currency ?? this.currency, { isShort });
  }
}

export default Payment;
