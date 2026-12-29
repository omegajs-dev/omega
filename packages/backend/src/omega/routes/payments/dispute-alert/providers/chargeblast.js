/**
 * Chargeblast dispute alert provider
 * Normalizes Chargeblast webhook payloads into a standard dispute alert shape
 *
 * Chargeblast sends two event types:
 *   alert.created: id, card, cardBrand, amount, transactionDate, processor, etc.
 *   alert.updated: same + externalOrder (charge ID), metadata (payment intent), customerEmail, etc.
 */
const { currencyDigits, toUnitAmount } = require('@omega.js/config/amounts');

module.exports = {
  /**
   * Normalize a Chargeblast webhook payload
   *
   * @param {object} body - Raw request body from Chargeblast
   * @param {object} options
   * @param {string} options.currency - What an alert that names no currency code is in
   * @returns {object} Normalized dispute alert
   */
  normalize(body, { currency }) {
    if (!body.id && !body.alertId) {
      throw new Error('Missing required field: id');
    }
    if (!body.card) {
      throw new Error('Missing required field: card');
    }
    if (!body.amount && body.amount !== 0) {
      throw new Error('Missing required field: amount');
    }
    if (!body.transactionDate) {
      throw new Error('Missing required field: transactionDate');
    }

    const cardStr = String(body.card);
    // Three letters or none: `$` and `US Dollar` are no code, and never cost the brand the alert
    const [code = currency] = /^[a-z]{3}$/i.exec(String(body.currency).trim()) ?? [];
    const chargedIn = code.toUpperCase();

    return {
      id: String(body.id || body.alertId),
      card: {
        last4: cardStr.slice(-4),
        brand: body.cardBrand ? String(body.cardBrand).toLowerCase() : null,
      },
      // Chargeblast sends a floating number, 128.44000001 for 128.44, and an alert refused
      // for its digits would cost the brand a dispute
      unitAmount: toUnitAmount(Number(body.amount).toFixed(currencyDigits(chargedIn)), chargedIn),
      currency: chargedIn,
      transactionDate: String(body.transactionDate).split(' ')[0], // date only, no time
      // `processor` and `subprovider` are CHARGEBLAST's own payload field names —
      // read verbatim, normalized onto our `provider` word on the way out
      provider: body.processor ? String(body.processor).toLowerCase() : 'stripe',
      alertType: body.alertType || null,
      customerEmail: body.customerEmail || null,
      // Stripe-specific IDs provided by Chargeblast on alert.updated events
      chargeId: body.externalOrder || null,
      paymentIntentId: body.metadata || null,
      stripeUrl: body.externalUrl || null,
      reasonCode: body.reasonCode || null,
      subprovider: body.subprovider || null,
      isRefunded: body.isRefunded || false,
    };
  },
};
