/**
 * Whether a service refused a request, which is an answer: an HTTP 4xx. Too many requests
 * (429), a fault of its own (5xx) and no status at all, when nothing answered, are none.
 *
 * @param {number|undefined} status - The HTTP status
 * @returns {boolean}
 */
function isRefused(status) {
  return status >= 400 && status < 500 && status !== 429;
}

module.exports = { isRefused };
