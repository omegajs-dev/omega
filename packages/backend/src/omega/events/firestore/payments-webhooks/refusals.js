const { stamp } = require('@omega.js/client/modules/stamp.js');
const { redactTextForLog } = require('../../../helpers/log-redaction.js');
const { moneyOf } = require('../../../libraries/payment/money.js');
const PayPal = require('../../../libraries/payment/providers/paypal.js');
const { storeWithoutPerson } = require('../../../libraries/person/erase.js');

/**
 * The payment pipeline's refusals: each refuse*() decides one event is not acted on,
 * says so loudly and answers the stamp the event's own doc carries; acknowledgeRefusal()
 * reports one and completes its doc (docs/backend/payment-system.md § Pipeline).
 */

// The one refusal that is no alarm, whose event's document keeps nothing of the person
const ACCOUNT_DELETED = 'account-deleted';

/**
 * Acknowledge an event the pipeline decided not to act on
 *
 * A refusal is a DECISION, not a failure: the doc completes, so the provider stops
 * redelivering, and a human reconciles from the stamp beside its `raw` payload. It is
 * also an attack signal, so the family is captured HERE, once, never in each catch.
 *
 * @param {object} webhookRef - The event's own Firestore document reference
 * @param {object} refusal - The stamp from the refuse*() that decided it
 * @param {object} event - What the report names it by: ctx, eventId (the webhook doc id),
 *   eventType, provider, and uid (the owner the event resolved to, or null)
 */
async function acknowledgeRefusal(webhookRef, refusal, { ctx, eventId, eventType, provider, uid }) {
  const refusedAt = stamp();

  reportRefusal(ctx, {
    message: `Payment webhook refused: ${refusal.reason} (${eventType} from ${provider}, event=${eventId})`,
    refusal: refusal,
    eventId: eventId,
    eventType: eventType,
    provider: provider,
    uid: uid,
  });

  await webhookRef.set({
    status: 'completed',
    transition: null,
    refusal: refusal,
    metadata: {
      completed: refusedAt,
    },
  }, { merge: true });
}

/**
 * Report a refusal to the error reporter, as a warning: a decision, not an exception.
 * IDS ONLY (docs/shared/monitoring.md): the payload never rides. Call it BEFORE the
 * stamp is written, since a refusal whose stamp cannot land is the more alarming one.
 * `omega.sentry` is null with no DSN, so the optional chain IS the no-op.
 * @param {object} ctx - Assistant instance
 * @param {object} options - Also the event's eventId, eventType, provider and uid
 * @param {string} options.message - What the dashboard shows as the title
 * @param {object} options.refusal - The stamp from the refuse*() that decided it
 * @param {object} [options.extra] - Ids beyond the stamp's own, if the refusal has any
 */
function reportRefusal(ctx, { message, refusal, eventId, eventType, provider, uid, extra = {} }) {
  ctx.omega.sentry?.captureMessage?.(message, {
    level: 'warning',
    // Searchable on the dashboard: the reason groups the family, the provider
    // says who sent it, and the event id is what a human looks the delivery up
    // by in the provider's own dashboard.
    tags: {
      refusal: refusal.reason,
      provider: provider,
      eventId: eventId,
    },
    ...(uid ? { user: { id: uid } } : {}),
    extra: {
      ...refusal,
      eventId: eventId,
      eventType: eventType,
      provider: provider,
      uid: uid || null,
      ...extra,
    },
  });
}

/**
 * Refuse a refund that has no purchase behind it, loudly, and say so on the record.
 * No order and no intent is written, so no revenue is invented. The stamp carries the id
 * of the capture the refund reversed, the only pointer back to the lost purchase.
 *
 * @param {object} options - Also ctx, eventId, eventType, provider, resourceType and uid
 * @param {object} options.resource - The refund resource fetched from the provider
 * @param {object|null} options.refundDetails - The library's { unitAmount, currency, reason }
 * @param {string} options.resourceId - The refund's own id
 * @param {string|null} options.orderId - The order the refund named, which does not exist
 * @returns {{ reason: string, captureId: string|null }} The refusal stamp for the event doc
 */
function refuseRefundWithoutOrder({ ctx, resource, refundDetails, eventId, eventType, provider, resourceType, resourceId, uid, orderId }) {
  // PayPal links a refund `up` to its capture; a provider with no such link answers null
  const captureId = PayPal.parseUpLinkId(resource?.links);

  ctx.error(`REFUND WITHOUT ORDER: ${eventType} (${provider}) reversed ${resourceType} ${resourceId} but payments-orders/${orderId || 'null'} does not exist, refusing to mint an order from a refund (owner=${uid}, capture=${captureId || 'unknown'}, amount=${moneyOf(refundDetails) || 'unknown'}). Stamped on payments-webhooks/${eventId} as refusal.reason=refund-without-order: the purchase behind this refund never wrote an order and needs manual reconciliation`);

  return {
    reason: 'refund-without-order',
    captureId: captureId,
  };
}

/**
 * Refuse an event whose resource the provider does not have
 *
 * The object the webhook carried is only what the caller posted, so it never stands in.
 * Acknowledged, not failed, since no retry brings the resource into being.
 *
 * @param {object} options - Also ctx, eventId, eventType, provider and resourceType
 * @param {Error} options.error - The classified failure the lookup threw
 * @param {string} options.resourceId - The resource the provider does not have
 * @param {string|null} options.uid - The owner the event parsed to, if any
 * @returns {{ reason: string, resourceType: string, resourceId: string }} The refusal stamp for the event doc
 */
function refuseResourceNotFound({ ctx, error, eventId, eventType, provider, resourceType, resourceId, uid }) {
  ctx.error(`RESOURCE NOT FOUND: ${eventType} (${provider}) named ${resourceType} ${resourceId}, which ${provider} does not have, refusing to process the event off the object its payload carried (event=${eventId}, owner=${uid || 'null'}): ${redactTextForLog(error.message)}. Stamped on payments-webhooks/${eventId} as refusal.reason=resource-not-found`);

  return {
    reason: 'resource-not-found',
    resourceType: resourceType,
    resourceId: resourceId,
  };
}

/**
 * Refuse an event whose payload claims a different owner than the provider's record
 *
 * Refused, never corrected to the provider's uid: an event that lies about its owner has
 * nothing left worth writing, and processing it quietly would hide the forgery.
 *
 * @param {object} options - Also ctx, eventId, eventType, provider, resourceType and resourceId
 * @param {string} options.payloadUid - The owner the payload claimed
 * @param {string} options.providerUid - The owner the provider's record carries
 * @param {string} options.source - Which of the provider's records answered ('record' | 'hosted-page')
 * @returns {{ reason: string, payloadUid: string, providerUid: string, source: string }} The refusal stamp for the event doc
 */
function refuseUidMismatch({ ctx, eventId, eventType, provider, resourceType, resourceId, payloadUid, providerUid, source }) {
  const answered = source === 'hosted-page'
    ? `whose ${provider} hosted page's pass_thru_content names uid=${providerUid}`
    : `whose ${provider} record belongs to uid=${providerUid}`;

  ctx.error(`UID MISMATCH: ${eventType} (${provider}) named ${resourceType} ${resourceId}, ${answered}, but the event's payload claims uid=${payloadUid}, refusing to write a resource onto an owner the provider does not agree with (event=${eventId}). Stamped on payments-webhooks/${eventId} as refusal.reason=uid-mismatch: an event that names a real resource under the wrong owner is a forgery until proven otherwise, and needs manual reconciliation`);

  return {
    reason: 'uid-mismatch',
    payloadUid: payloadUid,
    providerUid: providerUid,
    source: source,
  };
}

/**
 * Refuse a refund whose record belongs to a different order
 * The refund is looked up by an id the PAYLOAD carried, so a real sale paired with an
 * unrelated refund id would write another customer's numbers here. The record must
 * point back at the resource the event named (libraries/payment/refund-linkage.js).
 *
 * @param {object} options - Also ctx, eventId, eventType and provider
 * @param {Error} options.error - The linkage failure the lookup threw
 * @param {string|null} options.uid - The owner the event parsed to, if any
 * @returns {{ reason: string, refundType: string, refundId: string, resourceType: string, resourceId: string, linkedTo: string }} The refusal stamp for the event doc
 */
function refuseRefundNotLinked({ ctx, error, eventId, eventType, provider, uid }) {
  ctx.error(`REFUND NOT LINKED: ${eventType} (${provider}) named ${error.resourceType} ${error.resourceId}, but the ${error.refundType} ${error.refundId} its payload pointed at names ${error.field} ${error.linkedTo}, refusing to record another record's refund on this order (event=${eventId}, owner=${uid || 'null'}). Stamped on payments-webhooks/${eventId} as refusal.reason=refund-not-linked: a refund id the caller chose that resolves to someone else's record is a forgery until proven otherwise, and needs manual reconciliation`);

  return {
    reason: 'refund-not-linked',
    refundType: error.refundType,
    refundId: error.refundId,
    resourceType: error.resourceType,
    resourceId: error.resourceId,
    linkedTo: error.linkedTo,
  };
}

/**
 * Refuse to create a user doc for a uid this project has no auth user for
 *
 * Acknowledged, not failed, so the provider stops redelivering; a human reads the
 * warning and the stamp on the event's own doc.
 *
 * @param {object} options - Also ctx, eventId, eventType and provider
 * @param {string} options.uid - The owner the event resolved to
 * @param {string|null} options.orderId - The order the event named, if any
 * @returns {{ reason: string }} The refusal stamp for the event doc
 */
function refuseUserWithoutAuth({ ctx, eventId, eventType, provider, uid, orderId }) {
  ctx.warn(`USER WITHOUT AUTH: ${eventType} (${provider}) resolved to uid=${uid}, which has no auth user in this project and no user doc, refusing to create one from a payment event (event=${eventId}, order=${orderId || 'null'}). Stamped on payments-webhooks/${eventId} as refusal.reason=user-without-auth: the checkout behind this event belongs to another project, typically a local QA run against the emulator with real test-mode keys`);

  const refusal = { reason: 'user-without-auth' };

  // The stamp is the record, this is the alarm: money moved for a uid this project does
  // not have, and nobody knows to look. Reported from here because this refusal is
  // decided mid-processing and never passes acknowledgeRefusal().
  reportRefusal(ctx, {
    message: `Payment webhook refused: user without auth (uid=${uid})`,
    refusal: refusal,
    eventId: eventId,
    eventType: eventType,
    provider: provider,
    uid: uid,
    extra: { orderId: orderId || null },
  });

  return refusal;
}

/**
 * Refuse an event whose order was kept without its person, for their account is deleted. It is
 * nobody's fault and nothing to look into, so no alarm goes out.
 *
 * @param {object} options - Also ctx, eventId, eventType and provider
 * @param {string} options.orderId - The order the event named
 * @returns {{ reason: string }} The refusal stamp for the event doc
 */
function refuseDeletedAccount({ ctx, eventId, eventType, provider, orderId }) {
  ctx.log(`DELETED ACCOUNT: ${eventType} (${provider}) is about payments-orders/${orderId}, whose account is deleted, so nothing is done with it (event=${eventId}). Stamped on payments-webhooks/${eventId} as refusal.reason=${ACCOUNT_DELETED}`);

  return { reason: ACCOUNT_DELETED };
}

/**
 * Complete the event of a deleted account: its record stays, as every other one of theirs did
 * with the account, and names them no more (docs/backend/personal-data.md).
 *
 * @param {object} webhookRef - The event's own Firestore document reference
 * @param {object} refusal - The stamp from refuseDeletedAccount()
 * @param {object} event - Also ctx, orderId, and `stored`, the event's document
 */
async function completeWithoutPerson(webhookRef, refusal, { ctx, orderId, stored }) {
  await storeWithoutPerson({
    omega: ctx.omega,
    ref: webhookRef,
    stored,
    outcome: {
      status: 'completed',
      orderId: orderId,
      transition: null,
      refusal: refusal,
      metadata: {
        completed: stamp(),
      },
    },
  });
}

module.exports = {
  ACCOUNT_DELETED,
  completeWithoutPerson,
  refuseDeletedAccount,
  acknowledgeRefusal,
  refuseRefundWithoutOrder,
  refuseResourceNotFound,
  refuseUidMismatch,
  refuseRefundNotLinked,
  refuseUserWithoutAuth,
};
