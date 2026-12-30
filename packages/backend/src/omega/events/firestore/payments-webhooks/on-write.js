import path from 'path';
import { stamp } from '@omega.js/client/modules/stamp.js';
import transitions from './transitions/index.js';
import { trackPayment, isTrialConversion, resolveFirstCharge } from './analytics.js';
import { ACCOUNT_DELETED, acknowledgeRefusal, completeWithoutPerson, refuseDeletedAccount, refuseRefundWithoutOrder, refuseResourceNotFound, refuseUidMismatch, refuseRefundNotLinked, refuseUserWithoutAuth } from './refusals.js';
import loadProvider from '../../../libraries/load-provider.js';
import { isAccountGone } from '../../../libraries/auth-user.js';
import { isCapturing } from '../../../libraries/capture-gate.js';
import { instanceEnv } from '../../../libraries/env.js';
import { summarizeResults } from '../../../libraries/email/marketing/summarize-results.js';
import { refundOf } from '../../../libraries/payment/money.js';
import { takeJob } from '../../../libraries/take-job.js';
import account from '../../../helpers/account.js';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import { closeOpenCart } from './close-cart.js';
import { extractCustomerName } from './customer-name.js';
import { reportTurnedOff } from './report-turned-off.js';

/**
 * Firestore trigger: payments-webhooks/{eventId} onWrite
 *
 * Processes a pending webhook event (docs/backend/payment-system.md § Pipeline). The
 * provider's API is the ONLY trusted source, never the object the payload carried: a
 * lookup that cannot be answered refuses or defers, it never processes. A subscription
 * writes users/{uid}.subscription and its order, a one-time payment the order alone.
 */
export default async ({ ctx, context, change }) => {
  const omega = ctx.omega;
  const admin = omega.firebase.admin;

  // Short-circuit: deleted doc or non-pending status
  if (change.after.data()?.status !== 'pending') {
    return;
  }

  const eventId = context.params.eventId;
  const webhookRef = admin.firestore().doc(`payments-webhooks/${eventId}`);

  // A doc that already completed once and is pending again is a REPROCESS (a
  // redelivery, or a doc put back to pending) — the transitions that fire on the
  // event type alone must not dispatch their email a second time.
  const previouslyCompleted = change.before.data()?.status === 'completed';

  // The event as it stands once this run has it: the sweep may have counted a try meanwhile
  const dataAfter = await takeJob(admin, webhookRef);

  if (!dataAfter) {
    ctx.log(`Webhook ${eventId}: another run has it`);
    return;
  }

  // Whose the event is, as far as the run has found out: what its own payload claimed at first.
  // Hoisted with orderId, for the audit trail of the catch block
  let uid = dataAfter.owner;
  let orderId = null;
  let passThruOrderId = null;
  let library = null;

  // Whether this event was REFUSED — a terminal decision, taken before anything is
  // written. The failure path reads it: a refusal that could not even record itself
  // must not fall back to writing a doc the PAYLOAD named.
  let refused = false;

  // The transition claim this run WON, hoisted because it outlives the block that took
  // it. Settled at the end of the run: 'done', or 'failed' beside the webhook doc's own
  // failure stamp, so the cron's retry of this event id can retake it.
  const claimTicket = { orderId: null, transitionName: null };

  // What this run started to send, none of which ever rejects: the order email, the
  // analytics, the lists. A function that ended may send nothing more, so both ends of the
  // run wait for them, a good one once its outcome is written: none of them undoes a payment.
  const underway = [];

  try {
    const provider = dataAfter.provider;
    // What the event's own payload claimed about whose subscription this is. It
    // is a CLAIM, not the answer: once the lookup succeeds, the provider's record
    // is what steers the write and this is only what that is checked against.
    const payloadUid = dataAfter.owner;
    const raw = dataAfter.raw;
    const eventType = dataAfter.event?.type;
    // Where the event belongs: the parser's answer, which placeEvent() may settle below
    let { category, resourceType, resourceId } = dataAfter.event ?? {};
    // The refund's OWN id, which the parser keeps beside the resource the refund
    // reversed: an identifier, and the key its details are looked up by.
    const refundId = dataAfter.event?.refundId || null;
    // THIS charge's own id, where the event names one: the id one charge is
    // reported to the platforms under.
    let chargeId = dataAfter.event?.chargeId || null;

    ctx.log(`Processing webhook ${eventId}: provider=${provider}, eventType=${eventType}, category=${category}, resourceType=${resourceType}, resourceId=${resourceId}, uid=${uid || 'null'}`);

    // Validate category
    if (!category) {
      throw new Error(`Webhook event has no category — cannot process`);
    }

    // Load the shared library for this provider
    try {
      library = loadProvider(path.join(import.meta.dirname, '../../../libraries/payment/providers'), provider);
    } catch (e) {
      throw new Error(`Unknown provider library: ${provider}`);
    }

    // The provider API's answer is the ONLY thing this pipeline acts on: the object the
    // webhook carried is whatever the caller posted. So a failed lookup yields no
    // resource at all, only which KIND of failure it was.
    let resource;

    // What a refund actually moved, answered by the provider too: an amount read out of
    // the envelope is one the caller chose. Looked up in the same block, so a lookup
    // that fails is classified like the resource's.
    const isRefund = transitions.REFUND_EVENTS.includes(eventType);
    let refundDetails = null;

    // The provider records placement already read, kept for the run so no later step
    // reads one again. Never written to the webhook doc.
    let records = {};

    try {
      // Placed by the provider's record before the resource is read, for an event whose
      // payload may not name its subscription; the doc keeps the answer
      if (library.placeEvent) {
        const parsed = { ...dataAfter.event, chargeId };
        const placed = await library.placeEvent(parsed, { raw, ctx });

        records = placed.records || {};

        if (wasMoved(parsed, placed)) {
          ({ category, resourceType, resourceId } = placed);
          chargeId = placed.chargeId || null;

          await webhookRef.set({ event: { category, resourceType, resourceId, chargeId } }, { merge: true });

          ctx.log(`Webhook ${eventId} placed by ${provider}'s record: category=${category}, resourceType=${resourceType}, resourceId=${resourceId}, chargeId=${chargeId || 'null'}`);
        }
      }

      resource = recordInHand(records, resourceType, resourceId)
        || await library.fetchResource(resourceType, resourceId, { admin, ctx, eventType, raw, config: omega.config });

      if (isRefund && library.getRefundDetails) {
        refundDetails = await library.getRefundDetails(resource, { raw, refundId, eventType, resourceType, records, ctx });
      }
    } catch (e) {
      // The refund's record belongs to another order: its id came from the payload, and
      // an unrelated one would write another customer's numbers here. No retry can
      // relate two unrelated records, so it is refused and acknowledged.
      if (e.refundNotLinked) {
        refused = true;

        await acknowledgeRefusal(webhookRef, refuseRefundNotLinked({ ctx, error: e, eventId, eventType, provider, uid }), { ctx, eventId, eventType, provider, uid });

        return;
      }

      // Unreachable is not "gone": the answer exists and this attempt could not read
      // it, so the event DEFERS — the throw marks the doc failed and the retry sweep
      // (events/cron/frequent/sweep-jobs.js) is the reconciliation path.
      if (!e.notFound) {
        throw e;
      }

      // The provider affirmatively does not have it, so it is refused and acknowledged
      // rather than redelivered forever. The error names the lookup that missed, which
      // is not always the event's own resource: a refund has a lookup of its own.
      refused = true;

      await acknowledgeRefusal(webhookRef, refuseResourceNotFound({
        ctx,
        error: e,
        eventId,
        eventType,
        provider,
        resourceType: e.resourceType || resourceType,
        resourceId: e.resourceId || resourceId,
        uid,
      }), { ctx, eventId, eventType, provider, uid });

      return;
    }

    // The provider's record says who this event belongs to, by the uid we put on it, and
    // every line from here on names them. The payload's uid would let an event naming a REAL
    // resource steer its write onto any uid the caller typed; and some payloads
    // (PAYMENT.SALE) carry none, while the parent subscription does.
    const providerUid = library.getUid ? library.getUid(resource) : null;
    ctx = ctx.forUser(providerUid);

    // v2 resources spell the field `status`, v1 sale resources spell it `state`:
    // reading only the first reports `status=unknown` on a fetch that plainly
    // succeeded, which is exactly the confusion this line exists to prevent.
    const resourceStatus = resource.status ?? resource.state ?? 'unknown';
    ctx.log(`Fetched resource: type=${resourceType}, id=${resourceId}, status=${resourceStatus}, source=provider API`);

    // A Chargebee hosted-page checkout puts no uid on the subscription, but the page's
    // pass_thru_content holds ours, and that is a record of the PROVIDER's. Consult it
    // even when the payload claims a uid: that claim is the one that needs checking.
    let resolvedFromPassThru = false;

    if (providerUid) {
      // The payload's claim is only ever a cross-check now, and a claim that
      // contradicts the provider is refused outright — not silently corrected to
      // the provider's uid, because an event that lies about its owner has
      // nothing left in it worth acting on.
      if (payloadUid && payloadUid !== providerUid) {
        refused = true;

        await acknowledgeRefusal(webhookRef, refuseUidMismatch({ ctx, eventId, eventType, provider, resourceType, resourceId, payloadUid, providerUid, source: 'record' }), { ctx, eventId, eventType, provider, uid });

        return;
      }

      if (uid !== providerUid) {
        uid = providerUid;
        ctx.log(`UID resolved from fetched resource: uid=${uid}, provider=${provider}, resourceType=${resourceType}`);

        // Update the webhook doc with the resolved UID so it's persisted for debugging
        await webhookRef.set({ owner: uid }, { merge: true });
      }
    } else {
      const passThruResult = await library.resolveUidFromHostedPage?.(resourceId, ctx);
      ctx = ctx.forUser(passThruResult?.uid);

      if (passThruResult?.uid) {
        // The hosted page answered, so it is the record that steers — and a payload
        // that contradicts it earns the same refusal a contradicted record does.
        if (payloadUid && payloadUid !== passThruResult.uid) {
          refused = true;

          await acknowledgeRefusal(webhookRef, refuseUidMismatch({ ctx, eventId, eventType, provider, resourceType, resourceId, payloadUid, providerUid: passThruResult.uid, source: 'hosted-page' }), { ctx, eventId, eventType, provider, uid });

          return;
        }

        uid = passThruResult.uid;
        passThruOrderId = passThruResult.orderId || null;
        resolvedFromPassThru = true;
        ctx.log(`UID resolved from hosted page pass_thru_content: uid=${uid}, orderId=${passThruOrderId}, resourceId=${resourceId}`);

        await webhookRef.set({ owner: uid }, { merge: true });
      } else if (payloadUid) {
        // Nothing left to check against, so the payload steers. The hosted-page scan
        // covers only the last 25, so a miss is never "not this uid", and refusing on
        // it would break every older hosted-page checkout. This line is the only
        // warning that the write was never cross-checked.
        ctx.warn(`UID FALLBACK: ${eventType} (${provider}) — ${resourceType} ${resourceId} carries no uid metadata and no other ${provider} record answered for it, so the event's own payload steers this write unchecked (uid=${payloadUid}, event=${eventId})`);
      }
    }

    // Validate UID — must have one by now
    if (!uid) {
      throw new Error(`Webhook event has no UID — could not extract from webhook parse, fetched ${resourceType} resource, or hosted page pass_thru_content`);
    }

    // Backfill: if UID was resolved from pass_thru_content, set meta_data on the subscription
    // so future webhooks (renewals, cancellations) can resolve the UID directly
    if (resolvedFromPassThru && resourceType === 'subscription' && library.setMetaData) {
      underway.push(library.setMetaData(resource, { uid, orderId: passThruOrderId }, { env: instanceEnv(omega) })
        .then(() => ctx.log(`Backfilled meta_data on subscription ${resourceId} + customer: uid=${uid}, orderId=${passThruOrderId}`))
        .catch((e) => ctx.error(`Failed to backfill meta_data on ${resourceType} ${resourceId}: ${redactTextForLog(e.message)}`)));
    }

    const now = stamp();
    const webhookReceivedUNIX = dataAfter.metadata?.created?.timestampUNIX || now.timestampUNIX;

    // Extract orderId from resource (provider-agnostic)
    // Falls back to pass_thru_content orderId when meta_data wasn't available on the resource
    orderId = library.getOrderId(resource) || passThruOrderId;

    // Process the payment event (subscription or one-time)
    if (category !== 'subscription' && category !== 'one-time') {
      throw new Error(`Unknown event category: ${category}`);
    }

    const { transition, refusal } = await processPaymentEvent({ category, library, resource, resourceType, uid, provider, eventType, eventId, resourceId, chargeId, records, orderId, now, webhookReceivedUNIX, previouslyCompleted, ctx, isRefund, refundDetails, claimTicket, underway });

    // Mark webhook as completed (include transition name + any refusal for auditing/testing).
    // Both are written on EVERY pass, so a reprocess that now finds its order clears
    // the refusal it was stamped with rather than leaving a stale flag behind.
    if (refusal?.reason === ACCOUNT_DELETED) {
      await completeWithoutPerson(webhookRef, refusal, { ctx, orderId, stored: dataAfter });
    } else {
      await webhookRef.set({
        status: 'completed',
        owner: uid,
        orderId: orderId,
        transition: transition,
        refusal: refusal,
        metadata: {
          completed: now,
        },
      }, { merge: true });
    }

    ctx.log(`Webhook ${eventId} completed`);

    await Promise.all(underway);

    // Last, so a throw anywhere above still settles as `failed`
    await transitions.settleClaim({ admin, claim: claimTicket, status: 'done' });
  } catch (e) {
    ctx.error(`Webhook ${eventId} failed:`, redactTextForLog(e));

    // Ahead of the stamp: the sweep retries a `failed` event at once, and a retry that met
    // this run's claim would finish the payment with no mail and no lists
    await Promise.all(underway);

    // Count the attempt: the retry sweep (sweep-jobs.js) flips a failed doc
    // back to pending until this count reaches its ceiling. A PERMANENT failure (a
    // malformed envelope) is dead-lettered at once, since no retry can fix it.
    await webhookRef.set({
      status: 'failed',
      error: e.message || String(e),
      retryCount: (dataAfter.retryCount || 0) + 1,
      ...(e.permanent ? { deadLetter: true } : {}),
    }, { merge: true });

    // And release the claim the same way: the sweep re-runs this event id, and a
    // claim left standing would refuse the retry that is meant to finish the job.
    await transitions.settleClaim({ admin, claim: claimTicket, status: 'failed' });

    if (e.permanent) {
      ctx.error(`PERMANENT FAILURE: webhook ${eventId} (provider=${dataAfter.provider}, event=${dataAfter.event?.type || 'unknown'}) cannot be processed by any retry — dead-lettered on its first attempt: ${redactTextForLog(e.message)}`);
    }

    // A REFUSED event is already terminal: only the stamp recording it failed, and the
    // retry sweep re-lands that. Return before the payload-derived intent write below,
    // the one doc a refused forgery could still reach.
    if (refused) {
      ctx.warn(`Webhook ${eventId} was REFUSED and its refusal stamp did not land (${redactTextForLog(e.message)}): nothing else is written for a refused event, and the retry sweep re-lands the stamp`);

      return;
    }

    // A throw before the orderId was resolved (a fetchResource failure, an
    // unresolvable UID) would otherwise leave the intent pending forever — resolve
    // it from what IS available: the webhook doc, or the raw payload the provider
    // library can read an orderId out of.
    if (!orderId) {
      orderId = resolveOrderIdAfterFailure({ dataAfter, library, ctx }) || passThruOrderId;

      if (orderId) {
        ctx.log(`Resolved orderId ${orderId} for failed webhook ${eventId} from the webhook payload`);
      } else {
        ctx.warn(`Webhook ${eventId} failed with no resolvable orderId — its payments-intents doc (if any) stays pending and needs manual reconciliation`);
      }
    }

    // Mark intent as failed if we resolved the orderId before the error
    if (orderId) {
      await failIntent({ admin, orderId, uid, error: e });
    }
  }
};

/**
 * Mark an order's intent as failed. One that is there keeps its owner, whom the failed run may
 * not know. One that is made here gets whom the run knows, or nobody.
 *
 * @param {object} options
 * @param {object} options.admin - The firebase-admin handle
 * @param {string} options.orderId - The order the event named
 * @param {string|null|undefined} options.uid - Whose the event is, as far as the run found out
 * @param {Error} options.error - What ended the run
 * @returns {Promise<void>}
 */
async function failIntent({ admin, orderId, uid, error }) {
  const intentRef = admin.firestore().doc(`payments-intents/${orderId}`);

  await admin.firestore().runTransaction(async (transaction) => {
    const { exists } = await transaction.get(intentRef);

    transaction.set(intentRef, {
      ...(exists ? {} : { owner: uid || null }),
      status: 'failed',
      error: error.message || String(error),
      metadata: {
        completed: stamp(),
      },
    }, { merge: true });
  });
}

/**
 * Read the resource out of a webhook envelope
 *
 * IDENTIFIERS ONLY: this is the caller's own object, so it may name which order a
 * failed event belongs to and nothing more. A resource's state comes from the
 * provider's lookup. The Stripe-shaped default below serves only a library that
 * failed to load; every provider library exports extractResource().
 *
 * @param {object|null} library - Provider library (null when loading it was what failed)
 * @param {object} raw - The raw webhook payload the provider sent
 * @returns {object|null}
 */
function extractRawResource(library, raw) {
  if (library?.extractResource) {
    return library.extractResource(raw);
  }

  return raw?.data?.object || null;
}

/**
 * Whether placement moved the event: compared by what the webhook doc keeps, never by
 * identity, since an answer that carries `records` is a new object either way
 *
 * @param {object} parsed - The event as the parser left it
 * @param {object} placed - The library's placeEvent() answer
 * @returns {boolean}
 */
function wasMoved(parsed, placed) {
  return ['category', 'resourceType', 'resourceId', 'chargeId']
    .some((key) => (placed[key] || null) !== (parsed[key] || null));
}

/**
 * The record placement already read when it is the event's own resource (a one-time
 * refund's charge, an unplaced invoice), so the lookup is not made twice
 *
 * @param {object} records - placeEvent()'s records, keyed by resource type
 * @param {string} resourceType - The event's resource type
 * @param {string} resourceId - The event's resource id
 * @returns {object|null}
 */
function recordInHand(records, resourceType, resourceId) {
  const record = records[resourceType];

  return record?.id === resourceId ? record : null;
}

/**
 * Resolve the orderId for a webhook that threw before the happy path resolved one
 *
 * @param {object} options
 * @param {object} options.dataAfter - The webhook doc's data
 * @param {object|null} options.library - Provider library (null when loading it was what failed)
 * @param {object} options.ctx - Assistant instance
 * @returns {string|null}
 */
function resolveOrderIdAfterFailure({ dataAfter, library, ctx }) {
  // An earlier pass may already have stamped it on the doc
  if (dataAfter.orderId) {
    return dataAfter.orderId;
  }

  const rawObject = extractRawResource(library, dataAfter.raw);

  if (!library?.getOrderId || !rawObject) {
    return null;
  }

  // The same extraction the happy path uses, over the webhook payload instead of
  // the fetched resource
  try {
    return library.getOrderId(rawObject) || null;
  } catch (e) {
    ctx.error(`resolveOrderIdAfterFailure(): ${dataAfter.provider} getOrderId() threw on the webhook payload:`, redactTextForLog(e));
    return null;
  }
}

/**
 * Process a payment event (subscription or one-time): transform the resource, start the
 * transition's handler and the analytics, then write the user doc, the order and the
 * intent in ONE batch. It waits for no send: each goes on `underway`, for the caller.
 *
 * @returns {Promise<{ transition: string|null, refusal: object|null }>} What the
 *   caller stamps back on the event doc: the transition detected, and the refusal
 *   when the pipeline declined to act on the event at all.
 */
async function processPaymentEvent({ category, library, resource, resourceType, uid, provider, eventType, eventId, resourceId, chargeId, records, orderId, now, webhookReceivedUNIX, previouslyCompleted, ctx, isRefund, refundDetails, claimTicket, underway }) {
  const omega = ctx.omega;
  const admin = omega.firebase.admin;
  const isSubscription = category === 'subscription';

  // Staleness check: skip if a newer webhook already wrote to this order. Whose it is comes
  // first, since what a stale event stores would name a deleted person too
  let existingOrder = null;

  if (orderId) {
    const existingDoc = await admin.firestore().doc(`payments-orders/${orderId}`).get();
    if (existingDoc.exists) {
      existingOrder = existingDoc.data();

      // Nobody's: the deletion of its account kept it for the books
      if (existingOrder.owner === null) {
        return { transition: null, refusal: refuseDeletedAccount({ ctx, eventId, eventType, provider, orderId }) };
      }

      const existingUpdatedUNIX = existingOrder.metadata?.updated?.timestampUNIX || 0;
      if (webhookReceivedUNIX < existingUpdatedUNIX) {
        ctx.log(`Stale webhook ${eventId}: received=${webhookReceivedUNIX}, existing updated=${existingUpdatedUNIX}, skipping`);
        return { transition: null, refusal: null };
      }
    }
  } else {
    // The guard keys on the order — without one, an out-of-order delivery cannot be
    // detected at all. Processing continues, but the unguarded window is visible.
    ctx.warn(`Webhook ${eventId} has no orderId (provider=${provider}, ${resourceType} ${resourceId}) — the staleness guard cannot run, so an out-of-order delivery for this resource would be applied as-is`);
  }

  // A refund UPDATES a purchase, it can never DEFINE one: minting the order from it would
  // book a reversal as revenue. The purchase write can be missing (a lost webhook, or
  // PayPal delivering REFUNDED before the capture), so refuse and write nothing but
  // the stamp a human reconciles from.
  if (!isSubscription && isRefund && !existingOrder?.unified) {
    return {
      transition: null,
      refusal: refuseRefundWithoutOrder({ ctx, resource, refundDetails, eventId, eventType, provider, resourceType, resourceId, uid, orderId }),
    };
  }

  // Read current user doc (needed for transition detection + handler context)
  const userDoc = await admin.firestore().doc(`users/${uid}`).get();
  const userData = userDoc.exists ? userDoc.data() : {};

  ctx.log(`User doc for ${uid}: exists=${userDoc.exists}, subscription=${userData?.subscription?.product?.id || 'null'}`);
  ctx.debug(`User doc for ${uid}: email=${userData?.auth?.email || 'null'}, name=${userData?.personal?.name?.first || 'null'}`);

  // A user doc is born at SIGNUP, never at a payment event. A uid with no auth user is not
  // this project's customer: a QA checkout on the emulator with real test-mode keys
  // delivers its webhooks to the DEPLOYED backend. So an absent doc must prove its uid
  // before anything is written under it.
  if (await isAccountGone(admin, uid, userDoc)) {
    return {
      transition: null,
      refusal: refuseUserWithoutAuth({ ctx, eventId, eventType, provider, uid, orderId }),
    };
  }

  // A one-time refund's resource is the bare charge: it names no product and no price, so
  // nothing is derived from it. The refund merges onto the purchase, which keeps both. One
  // with no purchase to merge onto was refused above.
  const isOneTimeRefund = !isSubscription && isRefund;

  // Read checkout context from payments-intents (attribution, trackingConsent, request, discount,
  // supplemental, and the list price a thing bought once was sold at)
  let intentData = {};
  if (orderId) {
    const intentDoc = await admin.firestore().doc(`payments-intents/${orderId}`).get();
    intentData = intentDoc.exists ? intentDoc.data() : {};
  }

  // Transform raw resource → unified object, before anything is written: a product the
  // config does not hold throws here, permanently, and leaves the user and the order alone
  const transformOptions = { config: omega.config, eventName: eventType, eventId: eventId, intent: intentData, ctx };
  let unified;

  if (isOneTimeRefund) {
    const updatedBy = { event: { name: eventType, id: eventId }, date: now };

    unified = applyRefundToPurchase(existingOrder.unified, { refundDetails, updatedBy, now });
  } else {
    unified = isSubscription
      ? library.toUnifiedSubscription(resource, transformOptions)
      : library.toUnifiedOneTime(resource, transformOptions);
  }

  // Auto-fill user name from payment provider if not already set
  if (!userData?.personal?.name?.first) {
    const customerName = extractCustomerName(resource, resourceType);
    if (customerName?.first) {
      await admin.firestore().doc(`users/${uid}`).set({
        owner: uid,
        personal: { name: customerName },
      }, { merge: true });
      ctx.log(`Auto-filled the name of ${uid} from ${resourceType}`);
      ctx.debug(`Auto-filled the name of ${uid} from ${resourceType}:`, customerName);
    }
  }

  // A word about a plan nobody charges for, on a record that holds another one: the order hears
  // of it and the record does not. Decided on what the provider said, so ahead of the override
  // below, whose suspended plan counts as charged
  const held = isSubscription ? (userData.subscription || null) : null;
  const isAside = isSubscription && isAboutAnother(held, unified);

  // Override: suspend at once on a payment denial. Providers keep the sub active while retrying,
  // but we revoke access right away, and a retry that succeeds restores it. A plan beside the
  // record's gives no access to revoke.
  // PayPal: PAYMENT.SALE.DENIED, Stripe: invoice.payment_failed, Chargebee: payment_failed
  const PAYMENT_DENIED_EVENTS = ['PAYMENT.SALE.DENIED', 'invoice.payment_failed', 'payment_failed'];
  if (isSubscription && !isAside && PAYMENT_DENIED_EVENTS.includes(eventType) && unified.status === 'active') {
    ctx.log(`Overriding status to suspended: ${eventType} received but provider still says active`);
    unified.status = 'suspended';
  }

  ctx.log(`Unified ${category}: product=${unified.product.id}, status=${unified.status}`, unified);

  // What changed on a plan beside the record's is what its order did not say yet, so its first
  // end is told and a second one is not
  const before = isAside ? existingOrder?.unified || unified : held;

  // Build the order object (single source of truth for handlers + Firestore)
  const order = {
    id: orderId,
    type: category,
    owner: uid,
    productId: unified.product.id,
    provider: provider,
    // A refund event names the charge that reversed the payment, never the
    // checkout resource the purchase was made through — keep the purchase's own
    resourceId: isOneTimeRefund ? (existingOrder.resourceId || resourceId) : resourceId,
    unified: unified,
    attribution: intentData.attribution || {},
    trackingConsent: intentData.trackingConsent || null,
    // The requester's IP + user agent, which Meta and TikTok match a server conversion
    // on. Only the intent has them: a webhook's own request is the PROVIDER's, never
    // the customer's.
    request: intentData.request || null,
    discount: intentData.discount || null,
    supplemental: intentData.supplemental || {},
    metadata: {
      created: now,
      updated: now,
      updatedBy: {
        event: {
          name: eventType,
          id: eventId,
        },
      },
    },
  };

  // Detect and dispatch transition
  const shouldRunHandlers = !isCapturing(ctx);
  const transitionName = transitions.detectTransition(category, before, unified, eventType, { previouslyCompleted });

  if (!transitionName && previouslyCompleted && isRefund) {
    ctx.log(`Transition suppressed (idempotency): webhook ${eventId} already completed once, so its refund email was already sent`);
  }

  // The event that LOST the claim below, once there is one. Everything the
  // transition drives reads it: the handler, the analytics fire, and the marketing
  // sync would all three run twice for a racing pair, so all three are gated on it.
  let suppressedBy = null;

  if (transitionName) {
    ctx.log(`Transition detected: ${category}/${transitionName} (before.status=${before?.status || 'null'}, after.status=${unified.status})`);

    // Claim it before anything is dispatched: detection is a diff against the user doc,
    // so two webhooks in flight for one checkout BOTH detect the transition, and the
    // claim lets only one act. With no order there is nothing to claim on, and the
    // dispatch goes out unguarded.
    const claim = orderId
      ? await transitions.claim({ admin, orderId, uid, transitionName, eventId, now })
      : { claimed: true, eventId: eventId };

    if (!claim.claimed) {
      suppressedBy = claim.eventId;
      ctx.log(`Transition suppressed (claimed by ${suppressedBy}): ${category}/${transitionName} on payments-orders/${orderId}`);
    } else {
      // Hand the claim to the trigger, which settles it once the run ends. Only the
      // run that TOOK a claim may settle it, so a loser hands over nothing.
      claimTicket.orderId = orderId;
      claimTicket.transitionName = transitionName;

      if (shouldRunHandlers) {
        underway.push(transitions.dispatch(transitionName, category, {
          before, after: unified, order, uid, userDoc: userData, ctx, refundDetails,
        }));
      } else {
        ctx.log(`Transition handler skipped (testing mode): ${category}/${transitionName}`);
      }
    }
  }

  // Track payment analytics, with or without a transition: a renewal has none. A run that
  // lost the claim tracks NOTHING, or GA4 counts the conversion twice. Never null its
  // transition instead: the resolver would read the duplicate as a RENEWAL.
  if (suppressedBy) {
    ctx.log(`Payment analytics suppressed (claimed by ${suppressedBy}): ${category}/${transitionName} was already tracked`);
  } else {
    // Whether the charge was the subscription's first changes only the report: asked on
    // every run, it never rejects, so it can never fail the payment or the refund
    const firstCharge = await resolveFirstCharge({ library, category, transitionName, eventType, unified, before, resource, chargeId, records, provider, ctx });

    if (shouldRunHandlers) {
      underway.push(trackPayment({ category, transitionName, eventType, unified, order, userDoc: userData, refundDetails, before, uid, provider, chargeId, firstCharge, ctx }));
    } else {
      ctx.log(`Payment analytics skipped (testing mode): ${category}/${transitionName || 'no transition'}`);
    }
  }

  // A discount belongs to the one subscription it was applied to, and the merge below would
  // keep it forever, so a stamp naming another subscription clears it. One with no stamp
  // is adopted, never cleared on a guess. The RESOURCE must be a subscription: an invoice
  // or sale id never matches the stamp and would clear a live discount.
  const claimedDiscount = isSubscription && resourceType === 'subscription' && before?.discount?.valid === true ? before.discount : null;
  const liveResourceId = unified.payment?.resourceId || null;
  let discountWrite = null;

  if (claimedDiscount && liveResourceId) {
    if (!claimedDiscount.resourceId) {
      discountWrite = { resourceId: liveResourceId };
      ctx.log(`Adopting users/${uid}.subscription.discount onto ${liveResourceId}: the claim carries no subscription stamp, so it is the one it is riding`);
    } else if (claimedDiscount.resourceId !== liveResourceId) {
      discountWrite = account.User.EMPTY_DISCOUNT;
      ctx.log(`Clearing users/${uid}.subscription.discount: claimed on ${claimedDiscount.resourceId}, this event is for ${liveResourceId}, so the discount ended with the subscription it was applied to`);
    }
  }

  // The three writes this event produces — the user's subscription, the order and
  // the intent — land TOGETHER. As separate awaits, anything that threw between
  // them left the state split: a user paid with no order behind it, or an order
  // whose intent still says pending. The batch makes it all-or-nothing.
  const batch = admin.firestore().batch();

  // Write the unified subscription to the user doc. A charge that CONVERTED the trial
  // stamps `trial.outcome`, or the next renewal reads exactly like the conversion. It is
  // STATE, not reporting, so it is written whether or not the analytics ran, and the
  // trial-lapse sweep stamps the same field.
  if (isSubscription && !isAside) {
    const subscriptionWrite = { ...unified };

    if (discountWrite) {
      subscriptionWrite.discount = discountWrite;
    }

    if (isTrialConversion({ transitionName, eventType, unified, before })) {
      subscriptionWrite.trial = { ...unified.trial, outcome: 'converted' };
      ctx.log(`Trial converted: stamping users/${uid}.subscription.trial.outcome=converted (the first paid charge on ${unified.payment?.resourceId})`);
    }

    batch.set(admin.firestore().doc(`users/${uid}`), {
      owner: uid,
      subscription: subscriptionWrite,
    }, { merge: true });
  }

  if (orderId) {
    const orderRef = admin.firestore().doc(`payments-orders/${orderId}`);
    const orderSnap = await orderRef.get();

    // Only when absent, or it would overwrite cancel/refund data the endpoints set. Test
    // the field, never the document: the transition claim above wrote onto this order
    // first, so a brand-new one already EXISTS here.
    if (!orderSnap.data()?.requests) {
      order.requests = {
        cancellation: null,
        refund: null,
      };
    }

    if (orderSnap.exists) {
      // Preserve original created timestamp on subsequent webhook events
      order.metadata.created = orderSnap.data().metadata?.created || order.metadata.created;
    }

    // Write to payments-orders/{orderId}
    batch.set(orderRef, order, { merge: true });

    // Update payments-intents/{orderId} status to match webhook outcome
    batch.set(admin.firestore().doc(`payments-intents/${orderId}`), {
      owner: uid,
      status: 'completed',
      metadata: {
        completed: now,
      },
    }, { merge: true });
  }

  await batch.commit();

  if (isAside) {
    ctx.log(`Kept users/${uid}.subscription (product=${held.product.id}): ${unified.payment.resourceId} is charged no more, and the record holds another plan by now`);
  } else if (isSubscription) {
    ctx.log(`Updated users/${uid}.subscription: status=${unified.status}, product=${unified.product.id}`);

    // Sync marketing contact with updated subscription data. Suppressed on a lost claim
    // for the same reason the analytics fire is: the winner syncs this exact subscription
    // state, so the duplicate would only re-send the same contact.
    if (suppressedBy) {
      ctx.log(`Marketing sync suppressed (claimed by ${suppressedBy}): the subscription was already synced`);
    } else if (shouldRunHandlers) {
      const email = ctx.email;
      const updatedUserDoc = { ...userData, subscription: unified };
      underway.push(email.sync(updatedUserDoc)
        .then((r) => {
          ctx.log(`Marketing sync after payment of ${uid}: ${summarizeResults(r)}`);
          ctx.debug(`Marketing sync after payment of ${uid}:`, r);
        })
        .catch((e) => ctx.error('Marketing sync after payment failed:', redactTextForLog(e))));
    } else {
      ctx.log('Marketing sync skipped (testing mode)');
    }
  }

  if (orderId) {
    ctx.log(`Updated payments-orders/${orderId}: type=${category}, uid=${uid}, eventType=${eventType}`);
    ctx.log(`Updated payments-intents/${orderId}: status=completed`);
  }

  // Once for a purchase, whose two events race for the one claim
  if (transitionName && !suppressedBy) {
    reportTurnedOff({ ctx, uid, userData, provider, orderId, unified, transitionName });
  }

  // Only a completed purchase closes the shopper's cart; any other event leaves it be
  if (transitions.PURCHASE_TRANSITIONS.includes(transitionName)) {
    await closeOpenCart({ admin, uid, now, ctx });
  }

  return { transition: transitionName, refusal: null };
}

/**
 * Whether an event is about a plan that has ended, or runs out on its last day, while the record
 * holds another one that counts: one given by hand, which names no payment, or one bought since.
 *
 * @param {object|null} held - The subscription on the user's record
 * @param {object} unified - The subscription the event is about, as its provider has it
 * @returns {boolean}
 */
function isAboutAnother(held, unified) {
  return !account.isCharged(unified)
    && !!transitions.isPaid(held)
    && held.status !== 'cancelled'
    && (held.payment?.resourceId || null) !== unified.payment.resourceId;
}

/**
 * Record a refund on the unified purchase it reversed, which keeps its product, its
 * price and its resource; only the outcome changes.
 *
 * @param {object} purchase - The unified one-time object already on the order
 * @param {object} options
 * @param {object|null} options.refundDetails - The library's { unitAmount, currency, reason }
 * @param {object} options.updatedBy - The refund event's `{ event: { name, id }, date }`
 * @param {{ timestamp: string, timestampUNIX: number }} options.now - This run's stamp
 * @returns {object} Unified one-time object
 */
function applyRefundToPurchase(purchase, { refundDetails, updatedBy, now }) {
  return {
    ...purchase,
    status: 'refunded',
    payment: {
      ...purchase.payment,
      refund: {
        ...refundOf(refundDetails, purchase.payment),
        reason: refundDetails?.reason || null,
        date: now,
      },
      updatedBy: updatedBy,
    },
  };
}
