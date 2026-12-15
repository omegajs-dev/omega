/**
 * The ONE rule that says a refund record belongs to the event that named it.
 *
 * The payload picks the refund id, and that id imports numbers ACROSS records: an
 * unrelated refund from the same merchant account would book another customer's
 * amount onto this order. So each provider hands its back-pointer here.
 *
 * A record with nothing to compare is unproven, not wrong, so it proceeds: its log
 * line is the only warning that this refund was never cross-checked. Every
 * provider's back-pointer: docs/backend/payment-system.md
 * § A refund record has to belong to the event that named it.
 */

/**
 * Assert that a looked-up refund record points back at the event's resource
 * @param {object} options - Also `provider` (e.g. 'paypal') and `ctx`, for the messages
 * @param {string} options.refundType - What was looked up ('refund', 'credit_note', 'charge', 'transaction')
 * @param {string} options.refundId - The id it was looked up by
 * @param {string|null} options.field - The record's back-pointer field, named as the provider spells it
 * @param {string|null} options.found - What that field says the record belongs to
 * @param {string|null} options.expected - What the event says it should belong to
 * @param {string} options.resourceType - The event's resource type
 * @param {string} options.resourceId - The event's resource id
 * @throws {Error} Carrying `refundNotLinked` when the record belongs to something else
 */
function assertRefundLinkage({ provider, refundType, refundId, field, found, expected, resourceType, resourceId, ctx }) {
  if (!field || !found || !expected) {
    const message = `REFUND LINK UNPROVEN: ${provider} ${refundType} ${refundId} carries no ${field || 'back-pointer'} to check against ${resourceType} ${resourceId}, so this refund's numbers are recorded without being linked back to the resource the event named`;

    if (ctx?.warn) {
      ctx.warn(message);
    } else {
      console.warn(`[@omega.js/backend:payment:refund-linkage] ${message}`);
    }

    return;
  }

  if (found === expected) {
    return;
  }

  const failure = new Error(`${provider} ${refundType} ${refundId} names ${field} ${found}, but the ${resourceType} ${resourceId} this event is about is ${expected} — the refund belongs to another record`);

  failure.refundNotLinked = true;
  failure.provider = provider;
  failure.refundType = refundType;
  failure.refundId = refundId;
  failure.field = field;
  failure.linkedTo = found;
  failure.resourceType = resourceType;
  failure.resourceId = resourceId;

  throw failure;
}

module.exports = assertRefundLinkage;
