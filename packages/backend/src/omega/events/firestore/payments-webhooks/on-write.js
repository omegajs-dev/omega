import path from 'path';
import powertools from 'node-powertools';
import transitions from './transitions/index.js';
import { trackPayment, isTrialConversion, resolveFirstCharge } from './analytics.js';
import { acknowledgeRefusal, refuseRefundWithoutOrder, refuseResourceNotFound, refuseUidMismatch, refuseRefundNotLinked, refuseUserWithoutAuth } from './refusals.js';
import loadProvider from '../../../libraries/load-provider.js';
import { hasAuthUser } from '../../../libraries/auth-user.js';
import { isCapturing } from '../../../libraries/capture-gate.js';
import { instanceEnv } from '../../../libraries/env.js';
import account from '../../../helpers/account.js';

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

  const dataAfter = change.after.data();

  // Short-circuit: deleted doc or non-pending status
  if (!dataAfter || dataAfter.status !== 'pending') {
    return;
  }

  const eventId = context.params.eventId;
  const webhookRef = admin.firestore().doc(`payments-webhooks/${eventId}`);

  // A doc that already completed once and is pending again is a REPROCESS (a
  // redelivery, or a doc put back to pending) — the transitions that fire on the
  // event type alone must not dispatch their email a second time.
  const previouslyCompleted = change.before.data()?.status === 'completed';

  // Set status to processing
  await webhookRef.set({ status: 'processing' }, { merge: true });

  // Hoisted so orderId is available in catch block for audit trail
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

  try {
    const provider = dataAfter.provider;
    // What the event's own payload claimed about whose subscription this is. It
    // is a CLAIM, not the answer: once the lookup succeeds, the provider's record
    // is what steers the write and this is only what that is checked against.
    const payloadUid = dataAfter.owner;
    let uid = payloadUid;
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
      // (events/cron/frequent/retry-failed-webhooks.js) is the reconciliation path.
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

    // v2 resources spell the field `status`, v1 sale resources spell it `state`:
    // reading only the first reports `status=unknown` on a fetch that plainly
    // succeeded, which is exactly the confusion this line exists to prevent.
    const resourceStatus = resource.status ?? resource.state ?? 'unknown';
    ctx.log(`Fetched resource: type=${resourceType}, id=${resourceId}, status=${resourceStatus}, source=provider API`);

    // The provider's record says who this event belongs to, by the uid we put on it. The
    // payload's uid would let an event naming a REAL resource steer its write onto any
    // uid the caller typed; and some payloads (PAYMENT.SALE) carry none, while the
    // parent subscription does.
    const providerUid = library.getUid ? library.getUid(resource) : null;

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
      library.setMetaData(resource, { uid, orderId: passThruOrderId }, { env: instanceEnv(omega) })
        .then(() => ctx.log(`Backfilled meta_data on subscription ${resourceId} + customer: uid=${uid}, orderId=${passThruOrderId}`))
        .catch((e) => ctx.error(`Failed to backfill meta_data on ${resourceType} ${resourceId}: ${e.message}`));
    }

    // Build timestamps
    const now = powertools.timestamp(new Date(), { output: 'string' });
    const nowUNIX = powertools.timestamp(now, { output: 'unix' });
    const webhookReceivedUNIX = dataAfter.metadata?.created?.timestampUNIX || nowUNIX;

    // Extract orderId from resource (provider-agnostic)
    // Falls back to pass_thru_content orderId when meta_data wasn't available on the resource
    orderId = library.getOrderId(resource) || passThruOrderId;

    // Process the payment event (subscription or one-time)
    if (category !== 'subscription' && category !== 'one-time') {
      throw new Error(`Unknown event category: ${category}`);
    }

    const { transition, refusal } = await processPaymentEvent({ category, library, resource, resourceType, uid, provider, eventType, eventId, resourceId, chargeId, records, orderId, now, nowUNIX, webhookReceivedUNIX, previouslyCompleted, ctx, isRefund, refundDetails, claimTicket });

    // Mark webhook as completed (include transition name + any refusal for auditing/testing).
    // Both are written on EVERY pass, so a reprocess that now finds its order clears
    // the refusal it was stamped with rather than leaving a stale flag behind.
    await webhookRef.set({
      status: 'completed',
      owner: uid,
      orderId: orderId,
      transition: transition,
      refusal: refusal,
      metadata: {
        completed: {
          timestamp: now,
          timestampUNIX: nowUNIX,
        },
      },
    }, { merge: true });

    ctx.log(`Webhook ${eventId} completed`);

    // The transition is finished: its handler, its analytics fire and its marketing
    // sync are all away. Last, so a throw anywhere above still settles as `failed`.
    await transitions.settleClaim({ admin, claim: claimTicket, status: 'done' });
  } catch (e) {
    ctx.error(`Webhook ${eventId} failed: ${e.message}`, e);

    const now = powertools.timestamp(new Date(), { output: 'string' });
    const nowUNIX = powertools.timestamp(now, { output: 'unix' });

    // Count the attempt: the retry sweep (retry-failed-webhooks.js) flips a failed doc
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
      ctx.error(`PERMANENT FAILURE: webhook ${eventId} (provider=${dataAfter.provider}, event=${dataAfter.event?.type || 'unknown'}) cannot be processed by any retry — dead-lettered on its first attempt: ${e.message}`);
    }

    // A REFUSED event is already terminal: only the stamp recording it failed, and the
    // retry sweep re-lands that. Return before the payload-derived intent write below,
    // the one doc a refused forgery could still reach.
    if (refused) {
      ctx.warn(`Webhook ${eventId} was REFUSED and its refusal stamp did not land (${e.message}) — nothing else is written for a refused event, and the retry sweep re-lands the stamp`);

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
      await admin.firestore().doc(`payments-intents/${orderId}`).set({
        status: 'failed',
        error: e.message || String(e),
        metadata: {
          completed: {
            timestamp: now,
            timestampUNIX: nowUNIX,
          },
        },
      }, { merge: true });
    }
  }
};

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
    ctx.error(`resolveOrderIdAfterFailure(): ${dataAfter.provider} getOrderId() threw on the webhook payload: ${e.message}`, e);
    return null;
  }
}

/**
 * Process a payment event (subscription or one-time): transform the resource, dispatch
 * the transition handlers and the analytics (non-blocking), then write the user doc,
 * the order and the intent in ONE batch.
 *
 * @returns {Promise<{ transition: string|null, refusal: object|null }>} What the
 *   caller stamps back on the event doc: the transition detected, and the refusal
 *   when the pipeline declined to act on the event at all.
 */
async function processPaymentEvent({ category, library, resource, resourceType, uid, provider, eventType, eventId, resourceId, chargeId, records, orderId, now, nowUNIX, webhookReceivedUNIX, previouslyCompleted, ctx, isRefund, refundDetails, claimTicket }) {
  const omega = ctx.omega;
  const admin = omega.firebase.admin;
  const isSubscription = category === 'subscription';

  // Staleness check: skip if a newer webhook already wrote to this order
  let existingOrder = null;

  if (orderId) {
    const existingDoc = await admin.firestore().doc(`payments-orders/${orderId}`).get();
    if (existingDoc.exists) {
      existingOrder = existingDoc.data();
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
  const before = isSubscription ? (userData.subscription || null) : null;

  ctx.log(`User doc for ${uid}: exists=${userDoc.exists}, email=${userData?.auth?.email || 'null'}, name=${userData?.personal?.name?.first || 'null'}, subscription=${userData?.subscription?.product?.id || 'null'}`);

  // A user doc is born at SIGNUP, never at a payment event. A uid with no auth user is not
  // this project's customer: a QA checkout on the emulator with real test-mode keys
  // delivers its webhooks to the DEPLOYED backend. So an absent doc must prove its uid
  // before anything is written under it.
  if (!userDoc.exists && !(await hasAuthUser(admin, uid))) {
    return {
      transition: null,
      refusal: refuseUserWithoutAuth({ ctx, eventId, eventType, provider, uid, orderId }),
    };
  }

  // A one-time refund's resource is the bare charge: it names no product and no price, so
  // nothing is derived from it. The refund merges onto the purchase, which keeps both. One
  // with no purchase to merge onto was refused above.
  const isOneTimeRefund = !isSubscription && isRefund;

  // Transform raw resource → unified object, before anything is written: a product the
  // config does not hold throws here, permanently, and leaves the user and the order alone
  const transformOptions = { config: omega.config, eventName: eventType, eventId: eventId };
  let unified;

  if (isOneTimeRefund) {
    const updatedBy = { event: { name: eventType, id: eventId }, date: { timestamp: now, timestampUNIX: nowUNIX } };

    unified = applyRefundToPurchase(existingOrder.unified, { refundDetails, updatedBy, now, nowUNIX });
  } else {
    unified = isSubscription
      ? library.toUnifiedSubscription(resource, transformOptions)
      : library.toUnifiedOneTime(resource, transformOptions);
  }

  // Auto-fill user name from payment provider if not already set
  if (!userData?.personal?.name?.first) {
    const customerName = await extractCustomerName(resource, resourceType);
    if (customerName?.first) {
      await admin.firestore().doc(`users/${uid}`).set({
        personal: { name: customerName },
      }, { merge: true });
      ctx.log(`Auto-filled user name from ${resourceType}: ${customerName.first} ${customerName.last || ''}`);
    }
  }

  // Override: immediately suspend on payment denial
  // Providers keep the sub active while retrying, but we revoke access right away.
  // If the retry succeeds (e.g. PAYMENT.SALE.COMPLETED), it will restore active status.
  // PayPal: PAYMENT.SALE.DENIED, Stripe: invoice.payment_failed, Chargebee: payment_failed
  const PAYMENT_DENIED_EVENTS = ['PAYMENT.SALE.DENIED', 'invoice.payment_failed', 'payment_failed'];
  if (isSubscription && PAYMENT_DENIED_EVENTS.includes(eventType) && unified.status === 'active') {
    ctx.log(`Overriding status to suspended: ${eventType} received but provider still says active`);
    unified.status = 'suspended';
  }

  ctx.log(`Unified ${category}: product=${unified.product.id}, status=${unified.status}`, unified);

  // Read checkout context from payments-intents (attribution, trackingConsent, request, discount, supplemental)
  let intentData = {};
  if (orderId) {
    const intentDoc = await admin.firestore().doc(`payments-intents/${orderId}`).get();
    intentData = intentDoc.exists ? intentDoc.data() : {};
  }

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
      created: {
        timestamp: now,
        timestampUNIX: nowUNIX,
      },
      updated: {
        timestamp: now,
        timestampUNIX: nowUNIX,
      },
      updatedBy: {
        event: {
          name: eventType,
          id: eventId,
        },
      },
    },
  };

  // Detect and dispatch transition (non-blocking)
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
      ? await transitions.claim({ admin, orderId, transitionName, eventId, now, nowUNIX })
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
        transitions.dispatch(transitionName, category, {
          before, after: unified, order, uid, userDoc: userData, ctx, refundDetails,
        });
      } else {
        ctx.log(`Transition handler skipped (testing mode): ${category}/${transitionName}`);
      }
    }
  }

  // Track payment analytics (non-blocking), with or without a transition: a renewal has
  // none. A run that lost the claim tracks NOTHING, or GA4 counts the conversion twice.
  // Never null its transition instead: the resolver would read the duplicate as a
  // RENEWAL.
  if (suppressedBy) {
    ctx.log(`Payment analytics suppressed (claimed by ${suppressedBy}): ${category}/${transitionName} was already tracked`);
  } else {
    // Whether the charge was the subscription's first changes only the report: asked on
    // every run, it never rejects, so it can never fail the payment or the refund
    const firstCharge = await resolveFirstCharge({ library, category, transitionName, eventType, unified, before, resource, chargeId, records, provider, ctx });

    if (shouldRunHandlers) {
      trackPayment({ category, transitionName, eventType, unified, order, userDoc: userData, refundDetails, before, uid, provider, chargeId, firstCharge, ctx });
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
  if (isSubscription) {
    const subscriptionWrite = { ...unified };

    if (discountWrite) {
      subscriptionWrite.discount = discountWrite;
    }

    if (isTrialConversion({ transitionName, eventType, unified, before })) {
      subscriptionWrite.trial = { ...unified.trial, outcome: 'converted' };
      ctx.log(`Trial converted: stamping users/${uid}.subscription.trial.outcome=converted (the first paid charge on ${unified.payment?.resourceId})`);
    }

    batch.set(admin.firestore().doc(`users/${uid}`), {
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
      status: 'completed',
      metadata: {
        completed: {
          timestamp: now,
          timestampUNIX: nowUNIX,
        },
      },
    }, { merge: true });
  }

  await batch.commit();

  if (isSubscription) {
    ctx.log(`Updated users/${uid}.subscription: status=${unified.status}, product=${unified.product.id}`);

    // Sync marketing contact with updated subscription data (non-blocking).
    // Suppressed on a lost claim for the same reason the analytics fire is: the
    // winner syncs this exact subscription state, so the duplicate would only re-send
    // the same contact.
    if (suppressedBy) {
      ctx.log(`Marketing sync suppressed (claimed by ${suppressedBy}): the subscription was already synced`);
    } else if (shouldRunHandlers) {
      const email = ctx.email;
      const updatedUserDoc = { ...userData, subscription: unified };
      email.sync(updatedUserDoc)
        .then((r) => ctx.log('Marketing sync after payment:', r))
        .catch((e) => ctx.error('Marketing sync after payment failed:', e));
    } else {
      ctx.log('Marketing sync skipped (testing mode)');
    }
  }

  if (orderId) {
    ctx.log(`Updated payments-orders/${orderId}: type=${category}, uid=${uid}, eventType=${eventType}`);
    ctx.log(`Updated payments-intents/${orderId}: status=completed`);
  }

  // Mark abandoned cart as completed (non-blocking, fire-and-forget)
  const { default: { COLLECTION, STATUS } } = await import('../../../libraries/abandoned-cart-config.js');
  admin.firestore().doc(`${COLLECTION}/${uid}`).set({
    status: STATUS.COMPLETED,
    metadata: {
      updated: {
        timestamp: now,
        timestampUNIX: nowUNIX,
      },
    },
  }, { merge: true })
    .then(() => ctx.log(`Updated ${COLLECTION}/${uid}: status=completed`))
    .catch((e) => {
      // Ignore not-found — cart may not exist for this user
      if (e.code !== 5) {
        ctx.error(`Failed to update ${COLLECTION}/${uid}: ${e.message}`);
      }
    });

  return { transition: transitionName, refusal: null };
}

/**
 * Record a refund on the unified purchase it reversed, which keeps its product, its
 * price and its resource; only the outcome changes.
 *
 * @param {object} purchase - The unified one-time object already on the order
 * @param {object} options
 * @param {object|null} options.refundDetails - The library's { amount, currency, reason }
 * @param {object} options.updatedBy - The refund event's `{ event: { name, id }, date }`
 * @param {string} options.now - Timestamp string
 * @param {number} options.nowUNIX - Timestamp seconds
 * @returns {object} Unified one-time object
 */
function applyRefundToPurchase(purchase, { refundDetails, updatedBy, now, nowUNIX }) {
  return {
    ...purchase,
    status: 'refunded',
    payment: {
      ...purchase.payment,
      refund: {
        amount: refundDetails?.amount || null,
        currency: refundDetails?.currency || 'USD',
        reason: refundDetails?.reason || null,
        date: {
          timestamp: now,
          timestampUNIX: nowUNIX,
        },
      },
      updatedBy: updatedBy,
    },
  };
}

/**
 * Extract customer name from a raw payment provider resource
 *
 * @param {object} resource - Raw provider resource (Stripe subscription, session, invoice)
 * @param {string} resourceType - 'subscription' | 'session' | 'invoice'
 * @returns {{ first: string, last: string }|null}
 */
async function extractCustomerName(resource, resourceType) {
  let fullName = null;

  // Checkout sessions have customer_details.name
  if (resourceType === 'session') {
    fullName = resource.customer_details?.name;
  }

  // Invoices have customer_name
  if (resourceType === 'invoice') {
    fullName = resource.customer_name;
  }

  // PayPal orders have payer.name
  if (resourceType === 'order') {
    const givenName = resource.payer?.name?.given_name;
    const surname = resource.payer?.name?.surname;

    if (givenName) {
      const { capitalize } = await import('../../../libraries/infer-contact.js');
      return {
        first: capitalize(givenName) || null,
        last: capitalize(surname) || null,
      };
    }
  }

  // Chargebee subscriptions carry shipping_address / billing_address with first_name + last_name
  if (resourceType === 'subscription') {
    const addr = resource.shipping_address || resource.billing_address;
    if (addr?.first_name) {
      const { capitalize } = await import('../../../libraries/infer-contact.js');
      return {
        first: capitalize(addr.first_name) || null,
        last: capitalize(addr.last_name) || null,
      };
    }
  }

  if (!fullName) {
    return null;
  }

  const { capitalize } = await import('../../../libraries/infer-contact.js');
  const parts = fullName.trim().split(/\s+/);
  return {
    first: capitalize(parts[0]) || null,
    last: capitalize(parts.slice(1).join(' ')) || null,
  };
}
