/**
 * Does a provider's failure mean the resource is GONE, or that the provider was
 * unreachable? The one place that is decided, for every provider and caller
 * (docs/backend/payment-system.md § Pipeline, the lookup that cannot be answered).
 *
 * Anything unrecognized is transient: the cancel route force-writes a cancellation
 * on "gone", so an unknown error must never be the one that writes.
 *
 * PayPal's 422 for an already-cancelled subscription is NOT classified: its client
 * surfaces only `data.message`, so that 422 reads like any other validation failure.
 */

// Stripe has the object, in the mode the key is not of: the key is wrong, and nothing is gone
const OTHER_MODE = /a similar object exists in (live|test) mode/i;

// `PayPal API <status>: <message>`, the one shape the PayPal client throws with.
const PAYPAL_STATUS = /^PayPal API (\d{3})\b/;

/**
 * Does this provider error mean the resource is gone?
 *
 * @param {Error} e - The error a provider call threw
 * @returns {boolean}
 */
module.exports = function isAlreadyGone(e) {
  if (!e || OTHER_MODE.test(e.message)) {
    return false;
  }

  // Stripe's own code for "that object does not exist"
  if (e.code === 'resource_missing') {
    return true;
  }

  // Stripe + Chargebee both carry the HTTP status on the error
  if (e.statusCode === 404) {
    return true;
  }

  // PayPal carries it in the message only
  const paypalStatus = PAYPAL_STATUS.exec(e.message || '');

  return paypalStatus ? paypalStatus[1] === '404' : false;
};
