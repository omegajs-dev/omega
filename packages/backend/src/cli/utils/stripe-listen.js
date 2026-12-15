/**
 * The one `stripe listen` argument list, for the dev forwarder and the stripe-live
 * test lane. The CLI takes no exact API version: `--latest` builds events in Stripe's
 * newest, whose fields the backend reads the same as in STRIPE_API_VERSION.
 */

/**
 * @param {object} options
 * @param {string} options.forwardUrl - The local webhook endpoint
 * @param {string} options.apiKey - The Stripe secret key
 * @returns {string[]}
 */
function stripeListenArgs({ forwardUrl, apiKey }) {
  return ['listen', '--latest', '--forward-to', forwardUrl, '--api-key', apiKey];
}

module.exports = { stripeListenArgs };
