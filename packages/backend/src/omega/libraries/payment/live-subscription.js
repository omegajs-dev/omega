const path = require('path');
const loadProvider = require('../load-provider.js');

/**
 * One subscription as its payment service has it now, never omega's record of an earlier one.
 *
 * @param {object} library - The service's library (libraries/payment/providers/)
 * @param {string} resourceId - The subscription's number at the service
 * @param {object} context - `{ admin, ctx, config }`, as the library's fetchResource() takes it
 * @returns {Promise<object|null>} The service's own object, or null when it has none of that number
 * @throws {Error} When the service cannot answer. `notFound` on it means that something behind
 *   the subscription is missing (PayPal's plan)
 */
async function liveSubscription(library, resourceId, { admin, ctx, config }) {
  try {
    const live = await library.fetchResource('subscription', resourceId, { admin, ctx, config });

    // One with no status is a service saying it has none
    return live?.status ? live : null;
  } catch (e) {
    if (e.notFound && e.resourceType === 'subscription') {
      return null;
    }

    throw e;
  }
}

/**
 * How that subscription stands, by the service's id alone.
 * @param {string} provider - The service (`stripe`, `paypal`, …)
 * @param {string} resourceId - As liveSubscription() takes it, and `context` too
 * @param {object} [options]
 * @param {boolean} [options.withTerm] - Whether the term it is in is wanted too, as toTerm() answers it
 * @returns {Promise<{ status: string, cancellation: object }|null>} As toStanding() answers it, or null for none
 * @throws {Error} As liveSubscription() does, and for a service omega has no library of
 */
async function liveStanding(provider, resourceId, context, { withTerm = false } = {}) {
  const library = loadProvider(path.join(__dirname, 'providers'), provider);
  const live = await liveSubscription(library, resourceId, context);

  return live && { ...library.toStanding(live), ...(withTerm && library.toTerm(live)) };
}

module.exports = liveSubscription;
module.exports.liveStanding = liveStanding;
