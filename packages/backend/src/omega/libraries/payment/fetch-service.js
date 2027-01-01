/**
 * The ONE fetch of a payment service that omega asks without an SDK: PayPal, Chargebee and
 * Coinbase. A service that never answers is an error like any other that could not be reached
 * (fetch-failure.js), so nobody waits for it for good: no request, no webhook, no nightly job.
 */

// The limit of the backend's other services. A shorter one could cut off a payment that goes through
const TIMEOUT_MS = 60000;

/**
 * Ask a payment service.
 * @param {string} url - The address
 * @param {object} options - As `fetch` takes them
 * @returns {Promise<Response>} As `fetch` answers it. The limit holds while its body is read, too
 * @throws {Error} The one of `fetch`, or a TimeoutError
 */
function fetchService(url, options) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

module.exports = fetchService;
