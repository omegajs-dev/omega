/**
 * Coinbase Commerce webhook provider
 * Extracts and categorizes webhook event data from Coinbase Commerce
 *
 * Coinbase Commerce events: https://docs.cdp.coinbase.com/commerce-onchain/docs/webhooks
 *
 * Coinbase signs its deliveries with an `X-CC-Webhook-Signature` header and we do NOT
 * verify it, on purpose: the `?key=` check is the one boundary for every provider
 * (docs/backend/payment-system.md § Webhook Verification), and the body is trusted for
 * identifiers only.
 */

const CoinbaseLib = require('../../../../libraries/payment/providers/coinbase.js');

// Events we process. `charge:created` stays OUT: it is our OWN intent call answering, so
// it would write an order for a checkout nobody paid for. `charge:delayed` and
// `charge:resolved` stay OUT until it is decided what an under- or overpaid customer
// gets.
const SUPPORTED_EVENTS = new Set([
  'charge:confirmed',
  'charge:pending',
  'charge:failed',
]);

module.exports = {
  /**
   * Returns true if this event type should be saved and processed
   */
  isSupported(eventType) {
    return SUPPORTED_EVENTS.has(eventType);
  },

  /**
   * Parse a Coinbase Commerce webhook request
   * Extracts event data and determines category, resource type, resource ID, and UID
   *
   * @param {object} req - The raw HTTP request
   * @returns {object} { eventId, eventType, category, resourceType, resourceId, chargeId, refundId, raw, uid }
   */
  parseWebhook(req) {
    const body = req.body;
    const event = body?.event;

    // Validate event structure
    if (!event || !event.id || !event.type) {
      throw new Error('Invalid Coinbase Commerce webhook payload');
    }

    const charge = event.data || {};
    const eventType = event.type;

    let category = null;
    let resourceType = null;
    let resourceId = null;
    let chargeId = null;

    if (SUPPORTED_EVENTS.has(eventType)) {
      // Every supported event is a charge event, and a charge is one purchase
      category = 'one-time';
      resourceType = 'charge';
      // The endpoint reads either identifier, and the id is the stable one — a
      // code is the short human-facing handle on the hosted page
      resourceId = charge.id || charge.code || null;
      // A one-time purchase has exactly ONE charge, and this is it: the same id
      // the money event is deduplicated on
      chargeId = resourceId;
    }

    return {
      eventId: event.id,
      eventType: eventType,
      category: category,
      resourceType: resourceType,
      resourceId: resourceId,
      chargeId: chargeId,
      // Coinbase Commerce has no refund API and publishes no refund event, so no
      // coinbase delivery is ever about money going back
      refundId: null,
      raw: body,
      uid: CoinbaseLib.getUid(charge),
    };
  },
};
