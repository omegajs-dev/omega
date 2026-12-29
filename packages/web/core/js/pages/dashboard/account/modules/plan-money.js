/**
 * How the billing card says what comes off a plan's bills: when a discount that is on it does,
 * and the save offer before a cancel, in the currency the plan is billed in.
 */

// Libraries
import { INTERVAL_PER_CADENCE } from '@omega.js/client/modules/payment-cadences.js';
import { discountText } from '@omega.js/client/modules/price-text.js';
import { billedCurrency } from '__main_assets__/js/libs/payment-config.js';

/**
 * Which bills an applied discount comes off, in the cadence the subscription is actually
 * billed at. A permanent cut does not promise a single cycle.
 *
 * @param {object} discount
 * @param {object} subscription - the account's, whose plan it comes off
 * @returns {string}
 */
export function discountWhenText(discount, subscription) {
  if (discount.duration === 'forever') {
    return 'Applied to every bill for as long as you stay';
  }

  return `Applied to your next ${INTERVAL_PER_CADENCE[subscription.payment?.frequency] || 'bill'}`;
}

/**
 * What the save offer SAYS: the brand's own number and the plan's cadence, in the dialog's
 * promotional voice: short, forward, and the whole pitch in one line.
 *
 * @param {object} offer - the resolved `payment.winback`
 * @param {object} subscription - the account's, whose plan it comes off
 * @returns {string}
 */
export function winbackHeadline(offer, subscription) {
  const off = discountText(offer, billedCurrency(subscription));

  if (offer.duration === 'forever') {
    return `Take ${off} off for as long as you stay`;
  }

  return `Take ${off} off your next ${INTERVAL_PER_CADENCE[subscription.payment?.frequency] || 'cycle'}`;
}
