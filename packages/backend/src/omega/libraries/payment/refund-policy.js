/**
 * Refund policy: the ONE home of the brand's refund window.
 *
 * Every refund provider imports it, so a refund never depends on which button the
 * customer paid with. It also decides whether a ONE-TIME order is refundable: the
 * refund route enforces that answer and the account page's orders list shows its
 * button by it, so the page never offers a refund the route would refuse.
 */

const registry = require('./providers/index.js');

// Payments this many days old or younger refund in FULL. Older ones prorate by
// the days remaining in the billing period the payment bought.
const FULL_REFUND_DAYS = 7;

// Payments older than this are not eligible for a refund, whatever was bought.
const REFUND_WINDOW_SECONDS = 6 * 30 * 24 * 60 * 60;
const OUTSIDE_WINDOW_MESSAGE = 'Payments older than 6 months are not eligible for refunds';

/**
 * Is a payment recent enough to refund? An absent date cannot disqualify one.
 *
 * @param {number} [paidUNIX] - When the payment happened
 * @returns {boolean}
 */
function isWithinRefundWindow(paidUNIX) {
  if (!paidUNIX) {
    return true;
  }

  return paidUNIX >= Math.floor(Date.now() / 1000) - REFUND_WINDOW_SECONDS;
}

/**
 * What the days that are left of a billing period are worth: the refund of a payment older
 * than FULL_REFUND_DAYS. The provider makes sure that the period ends after it starts.
 *
 * @param {number} unitAmount - What was paid for the period
 * @param {object} period
 * @param {number} period.startUNIX - Its start, in seconds
 * @param {number} period.endUNIX - Its end, in seconds
 * @returns {number} A whole number in the currency's smallest unit, 0 once the period has ended
 */
function proratedAmount(unitAmount, { startUNIX, endUNIX }) {
  const secondsLeft = Math.max(0, endUNIX - (Date.now() / 1000));

  return Math.round((secondsLeft / (endUNIX - startUNIX)) * unitAmount);
}

/**
 * Why this one-time order cannot be refunded, if it cannot.
 *
 * Ownership is deliberately NOT here: that is an authorization question the
 * caller answers (the refund route compares the order's owner against the
 * caller; the orders route only ever reads the caller's own).
 *
 * @param {object} order - The payments-orders document
 * @returns {{ reason: string, message: string }|null} The refusal, or null when the order is refundable
 */
function oneTimeRefundRefusal(order) {
  if (!order || order.type !== 'one-time') {
    return { reason: 'not-one-time', message: 'That order is not a one-time purchase' };
  }

  // requests.refund covers the in-app path; unified.status covers a refund issued
  // from the provider dashboard, which arrives by webhook and writes no request
  if (order.requests?.refund || order.unified?.status === 'refunded') {
    return { reason: 'already-refunded', message: 'This purchase has already been refunded' };
  }

  // Nothing was captured, so there is nothing to reverse. Every provider library
  // writes 'completed' for a successful purchase, and a failed checkout still has a
  // provider and a resourceId, so no other refusal here would catch it
  if (order.unified?.status !== 'completed') {
    return { reason: 'not-completed', message: 'That purchase has not completed' };
  }

  // The purchase date is the order's creation; the last webhook write is the fallback
  const purchasedUNIX = order.metadata?.created?.timestampUNIX
    || order.unified?.payment?.updatedBy?.date?.timestampUNIX;

  if (!isWithinRefundWindow(purchasedUNIX)) {
    return { reason: 'outside-window', message: OUTSIDE_WINDOW_MESSAGE };
  }

  const provider = order.provider || order.unified?.payment?.provider;
  const resourceId = order.resourceId || order.unified?.payment?.resourceId;

  if (!provider || !resourceId) {
    return { reason: 'missing-payment-details', message: 'Order payment details not found' };
  }

  // Last, because it is the least specific thing wrong with an order. An id
  // with no registry row is left to the route's own "Unknown provider"
  const capability = registry.paymentProvider(provider);

  if (capability && !capability.refundable) {
    return { reason: 'provider-cannot-refund', message: `${capability.name} purchases cannot be refunded automatically. Contact support and we will arrange it by hand.` };
  }

  return null;
}

module.exports = {
  FULL_REFUND_DAYS,
  REFUND_WINDOW_SECONDS,
  OUTSIDE_WINDOW_MESSAGE,
  isWithinRefundWindow,
  proratedAmount,
  oneTimeRefundRefusal,
};
