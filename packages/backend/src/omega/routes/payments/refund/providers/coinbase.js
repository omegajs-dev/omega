/**
 * Coinbase Commerce refund provider: the explicit UNSUPPORTED one, as there is no
 * refund API (docs/backend/payment-system.md § Refunds).
 *
 * The file still EXISTS because a missing one makes the route answer "Unknown
 * provider", which is wrong. The refund route refuses a crypto order before it loads a
 * provider, so a caller that reaches these functions went around that refusal: they
 * throw rather than record a refund that never happened.
 */

const UNSUPPORTED = 'Coinbase Commerce has no refund API — a crypto refund is a manual transfer from the Coinbase Commerce dashboard';

module.exports = {
  /**
   * Refund a Coinbase subscription — there is no such thing to refund
   * @throws {Error} always
   */
  async processRefund() {
    throw new Error(`${UNSUPPORTED} (and Coinbase Commerce has no subscriptions at all)`);
  },

  /**
   * Refund a Coinbase ONE-TIME purchase — unsupported, by the provider
   * @throws {Error} always
   */
  async processOneTimeRefund() {
    throw new Error(UNSUPPORTED);
  },
};
