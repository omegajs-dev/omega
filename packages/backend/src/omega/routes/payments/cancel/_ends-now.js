const isTrialing = require('./_is-trialing.js');

/**
 * Does this subscription end at once when it is cancelled, with no paid time to serve out?
 *
 * A running trial, which was never paid, and a plan whose payment failed: it gives no access,
 * and its service would try the charge again until the term ends. Where the status does not tell,
 * the service's term says whether paid time is left (`hasPaidTime`): a plan paused at PayPal
 * keeps it, and one with an open invoice at Chargebee has none.
 *
 * @param {object} [subscription] - The user's subscription object
 * @returns {boolean}
 */
module.exports = function endsNow(subscription) {
  return isTrialing(subscription) || !(subscription?.hasPaidTime ?? subscription?.status !== 'suspended');
};

/**
 * What ends it, in words for a log line. The status alone does not say it: Chargebee and PayPal
 * go on calling a plan active, the one with an open invoice, the other after a failed payment.
 */
module.exports.why = (subscription) => {
  if (isTrialing(subscription)) {
    return 'a trial';
  }

  return subscription.payment?.provider === 'chargebee' && subscription.hasPaidTime === false
    ? 'an unpaid invoice'
    : 'a payment that failed';
};
