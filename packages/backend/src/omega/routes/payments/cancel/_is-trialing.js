/**
 * Is this subscription still INSIDE its free trial?
 *
 * Conversion moves `expires` out past `trial.expires`, so a converted trial reads
 * false. One that ran out and has not been swept still reads true: nothing was paid.
 * The expiry has to EXIST to match: this answer also waives the 24-hour cancel guard,
 * and a guard must never be waived by missing data.
 *
 * @param {object} [subscription] - The user's subscription object
 * @returns {boolean}
 */
module.exports = function isTrialing(subscription) {
  const trialExpires = subscription?.trial?.expires?.timestampUNIX;

  return !!(subscription?.trial?.claimed
    && subscription?.status === 'active'
    && trialExpires
    && trialExpires === subscription?.expires?.timestampUNIX);
};
