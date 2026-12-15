/**
 * PayPal webhook provider
 * Extracts, validates, and categorizes webhook event data from PayPal
 *
 * PayPal webhook events: https://developer.paypal.com/api/rest/webhooks/event-names/
 */

// Events we process, mapped to their category
const SUPPORTED_EVENTS = new Set([
  // Subscription lifecycle
  'BILLING.SUBSCRIPTION.ACTIVATED',
  'BILLING.SUBSCRIPTION.UPDATED',
  'BILLING.SUBSCRIPTION.CANCELLED',
  'BILLING.SUBSCRIPTION.SUSPENDED',
  'BILLING.SUBSCRIPTION.EXPIRED',
  'BILLING.SUBSCRIPTION.RE-ACTIVATED',

  // Payment events (subscription billing)
  'PAYMENT.SALE.COMPLETED',
  'PAYMENT.SALE.DENIED',
  'PAYMENT.SALE.REFUNDED',

  // One-time order events
  'CHECKOUT.ORDER.APPROVED',

  // The refund of a one-time v2 Order. Its siblings stay OUT: CAPTURE.COMPLETED,
  // PENDING and DENIED describe the capture fetchResource('order') performs itself, so
  // one purchase would be processed twice, and CAPTURE.REVERSED needs its own tested
  // payload first.
  'PAYMENT.CAPTURE.REFUNDED',
]);

module.exports = {
  /**
   * Returns true if this event type should be saved and processed
   */
  isSupported(eventType) {
    return SUPPORTED_EVENTS.has(eventType);
  },

  /**
   * Parse a PayPal webhook request
   * Extracts event data and determines category, resource type, resource ID, and UID
   *
   * @param {object} req - The raw HTTP request
   * @returns {object} { eventId, eventType, category, resourceType, resourceId, chargeId, refundId, raw, uid }
   */
  parseWebhook(req) {
    const event = req.body;

    // Validate event structure
    if (!event || !event.id || !event.event_type) {
      throw new Error('Invalid PayPal webhook payload');
    }

    const resource = event.resource || {};
    const eventType = event.event_type;

    let category = null;
    let resourceType = null;
    let resourceId = null;
    let uid = null;
    // The REFUND's own id, the key its amounts are looked up by: a refund event's
    // resourceId is reassigned to the sale/capture the refund reversed
    let refundId = null;
    // THIS charge's own id, PayPal's sale id. The resourceId is the billing agreement,
    // constant for the whole subscription, so it can never key a single charge. A
    // one-time purchase has exactly one charge and the order names it.
    let chargeId = null;

    if (eventType.startsWith('BILLING.SUBSCRIPTION.')) {
      // Subscription lifecycle events
      category = 'subscription';
      resourceType = 'subscription';
      resourceId = resource.id; // PayPal subscription ID (I-xxx)

      // Parse uid from custom_id
      uid = parseUidFromCustomId(resource.custom_id);

    } else if (eventType === 'PAYMENT.SALE.COMPLETED' || eventType === 'PAYMENT.SALE.DENIED') {
      // Payment sale — determine if it's for a subscription
      const billingAgreementId = resource.billing_agreement_id;

      if (billingAgreementId) {
        // Subscription payment
        category = 'subscription';
        resourceType = 'subscription';
        resourceId = billingAgreementId; // This is the subscription ID
        chargeId = resource.id || null; // The sale — one per recurring charge

        uid = parseUidFromCustomId(resource.custom_id);
      } else {
        // One-time payment — skip for now (not yet supported)
        category = null;
      }

    } else if (eventType === 'CHECKOUT.ORDER.APPROVED') {
      // One-time order approved by buyer — will be captured in fetchResource
      category = 'one-time';
      resourceType = 'order';
      resourceId = resource.id; // PayPal order ID

      // Parse uid from purchase_units custom_id
      uid = parseUidFromCustomId(resource.purchase_units?.[0]?.custom_id);

    } else if (eventType === 'PAYMENT.SALE.REFUNDED') {
      // Refund — linked to a subscription via billing_agreement_id
      const billingAgreementId = resource.billing_agreement_id;

      if (billingAgreementId) {
        category = 'subscription';
        resourceType = 'subscription';
        resourceId = billingAgreementId;
        // The sale this refund reversed, so the refund names the same id that
        // charge was recorded under ([#656]).
        chargeId = resource.sale_id || null;
      } else {
        // No billing agreement behind it: this is the refund of a one-time purchase,
        // and the sale it reversed is the resource the event carries
        category = 'one-time';
        resourceType = 'sale';
        resourceId = resource.sale_id || resource.id;
      }

      // The v1 refund resource IS the event's own resource — its id is the refund's
      refundId = resource.id || null;

      uid = parseUidFromCustomId(resource.custom_id);

    } else if (eventType === 'PAYMENT.CAPTURE.REFUNDED') {
      // The v2 twin of the branch above: a one-time purchase made through v2 Orders
      // refunds as a capture refund, and the v2 Refund names the CAPTURE it reversed
      // through its HATEOAS `up` link
      category = 'one-time';
      resourceType = 'capture';
      resourceId = resource.capture_id || parseCaptureIdFromLinks(resource.links) || resource.id;

      // The v2 Refund resource IS the event's own resource — its id is the refund's
      refundId = resource.id || null;

      uid = parseUidFromCustomId(resource.custom_id);
    }

    return {
      eventId: event.id,
      eventType: eventType,
      category: category,
      resourceType: resourceType,
      resourceId: resourceId,
      chargeId: chargeId,
      refundId: refundId,
      raw: event,
      uid: uid,
    };
  },
};

/**
 * The capture id a v2 Refund's HATEOAS links name.
 *
 * PayPal v2 resources point UP at what they came from: a refund's `up` link is
 * the capture it reversed. Only a link that is actually a captures endpoint
 * counts — the same `up` rel names the ORDER on other resources.
 * @param {Array} links - The resource's `links` array
 * @returns {string|null} The capture id, or null when no link names one
 */
function parseCaptureIdFromLinks(links) {
  for (const link of links || []) {
    const match = String(link?.href || '').match(/\/v2\/payments\/captures\/([^/?#]+)/);

    if (match) {
      return match[1];
    }
  }

  return null;
}

/**
 * Parse uid from PayPal custom_id format: uid:{uid},orderId:{orderId}
 * @param {string} customId
 * @returns {string|null}
 */
function parseUidFromCustomId(customId) {
  if (!customId) {
    return null;
  }

  for (const part of customId.split(',')) {
    const [key, ...valueParts] = part.split(':');

    if (key === 'uid') {
      return valueParts.join(':') || null;
    }
  }

  return null;
}
