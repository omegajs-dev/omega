const isAlreadyGone = require('./provider-errors.js');

/**
 * The ONE way a provider library reports a lookup it could not answer. Never fall back
 * to the payload the WEBHOOK carried: whoever posted the event supplied it, and the
 * provider's own answer is the only trusted source.
 *
 * - `notFound: true`: the provider does not have it, so the pipeline refuses the event.
 * - `notFound: false`: a timeout, a 5xx, an expired key, so the pipeline defers and retries.
 *
 * The split is provider-errors.js; the pipeline is docs/backend/payment-system.md.
 */

/**
 * Wrap a failed provider lookup as the classified error the pipeline branches on
 *
 * @param {Error} error - The error the provider call threw
 * @param {object} options
 * @param {string} options.provider - Provider name (e.g. 'stripe')
 * @param {string} options.fn - The library method that made the call, so the message names its own call site (e.g. 'getRefundDetails')
 * @param {string} options.resourceType - Resource type that was being fetched
 * @param {string} options.resourceId - Resource ID that was being fetched
 * @param {string} [options.consequence] - What the failed call did NOT do (e.g. an uncaptured capture)
 * @returns {Error} The error to throw, carrying `notFound` plus what it was about
 */
function fetchFailure(error, { provider, fn, resourceType, resourceId, consequence }) {
  const notFound = isAlreadyGone(error);
  const verdict = notFound
    ? `${provider} does not have ${resourceType} ${resourceId}`
    : `${provider} could not be reached for ${resourceType} ${resourceId}`;
  const suffix = consequence ? ` — ${consequence}` : '';

  const failure = new Error(`${provider} ${fn}(${resourceType}/${resourceId}) failed — ${verdict}: ${error?.message || error}${suffix}`);

  failure.notFound = notFound;
  failure.provider = provider;
  failure.resourceType = resourceType;
  failure.resourceId = resourceId;
  failure.cause = error;

  return failure;
}

module.exports = fetchFailure;
