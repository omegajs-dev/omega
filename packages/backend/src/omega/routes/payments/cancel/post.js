import path from 'path';
import { stamp } from '@omega.js/client/modules/stamp.js';
import account from '../../../helpers/account.js';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import { mergeAllExisting } from '../../../libraries/existing-doc.js';
import loadProvider from '../../../libraries/load-provider.js';
import { liveStanding } from '../../../libraries/payment/live-subscription.js';
import endsNow from './_ends-now.js';

/**
 * POST /payments/cancel
 * Cancels a subscription at its provider: the caller's own, or for an admin the one of the `uid`
 * they name. A paid one runs to the end of the current billing period, a trial and one whose
 * payment failed end at once (./_ends-now.js), and the provider says which it is.
 * The resulting webhook triggers the Firestore pipeline which updates subscription state
 * and fires the transition handler, whose mail goes to the person whoever cancelled.
 * Stores the cancellation reason/feedback on payments-orders/{orderId}.requests.cancellation.
 * Answers `ended`: true when the plan is over now, false when it runs to its last day.
 */
export default async ({ ctx, omega, user, data }) => {
  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  const uid = data.uid || user.auth.uid;
  const isOwn = uid === user.auth.uid;
  const confirmed = data.confirmed;

  // Require admin to cancel for other users
  if (!isOwn && !user.roles.admin) {
    return ctx.respond('Admin required', { code: 403 });
  }

  // The admin key is no account, so it has no plan of its own
  if (!uid) {
    return ctx.respond('Missing uid: name the account whose plan is cancelled', { code: 400 });
  }

  // Require explicit confirmation
  if (!confirmed) {
    return ctx.respond('Cancellation must be confirmed', { code: 400 });
  }

  // The lines from here on name the account acted on, not an admin who acts on it
  ctx = ctx.forUser(uid);

  const { subscription } = isOwn ? user : (await omega.utilities.getExisting('users', uid, 'User')).data();

  // Require an active or suspended paid subscription
  if (!subscription || (subscription.status !== 'active' && subscription.status !== 'suspended') || subscription.product?.id === 'basic') {
    ctx.log(`Cancel rejected: uid=${uid}, status=${subscription?.status}, product=${subscription?.product?.id}`);
    return ctx.respond('No active paid subscription found', { code: 400 });
  }

  // `skipGuards` arrives in the request body, so it is a REQUEST, not a decision:
  // it is honored for an admin, or anywhere outside a real deployment (the test
  // suites and the dev palette cancel seeded subscriptions minutes old). Every
  // other caller is ignored — loudly — and the guards below run as normal.
  const mayBypassGuards = user.roles?.admin === true || ctx.isDevelopment() || ctx.isTesting();
  const skipGuards = data.skipGuards === true && mayBypassGuards;

  if (data.skipGuards === true && !mayBypassGuards) {
    ctx.warn(`Ignoring skipGuards on cancel: uid=${uid} is not permitted to bypass the cancellation guards`);
  }

  // Guard: subscription younger than 24 hours (privileged callers may bypass via skipGuards).
  // It stops a cancellation racing a PAID checkout that is still settling. One that ends now is
  // exempt: a TRIAL has no payment to settle, and people often cancel one the day it starts.
  const startDateUNIX = subscription.payment?.startDate?.timestampUNIX;
  if (!skipGuards && !endsNow(subscription) && startDateUNIX) {
    const ageMs = Date.now() - (startDateUNIX * 1000);
    const twentyFourHoursMs = 24 * 60 * 60 * 1000;
    if (ageMs < twentyFourHoursMs) {
      ctx.log(`Cancel rejected: uid=${uid}, subscription is only ${Math.round(ageMs / 1000 / 60)} minutes old`);
      return ctx.respond('Your subscription is still being set up. Please try again after 24-48 hours.', { code: 400 });
    }
  }

  // Guard: already pending cancellation. Where a payment has failed since, its service goes on
  // trying it until the last day, so that one can be cancelled again and ends now
  if (subscription.cancellation?.pending === true && subscription.status !== 'suspended') {
    ctx.log(`Cancel rejected: uid=${uid}, cancellation already pending`);
    return ctx.respond('Subscription is already pending cancellation', { code: 400 });
  }

  const provider = subscription.payment?.provider;
  const resourceId = subscription.payment?.resourceId;

  if (!provider || !resourceId) {
    ctx.log(`Cancel rejected: uid=${uid}, missing provider=${provider} or resourceId=${resourceId}`);
    return ctx.respond('Subscription payment details not found', { code: 400 });
  }

  // Load the provider module
  let providerModule;
  try {
    providerModule = loadProvider(path.join(import.meta.dirname, 'providers'), provider);
  } catch (e) {
    return ctx.respond(`Unknown provider: ${provider}`, { code: 400 });
  }

  // The provider's own word decides how the plan ends, for the record can be an event behind
  let live;
  try {
    const standing = await liveStanding(provider, resourceId, { admin: omega.firebase.admin, ctx, config: omega.config }, { withTerm: true });

    // Over there, so the record is a dead one on our side alone. A number the provider does not
    // know says so of a suspended plan only: of a running one it can be the wrong key
    if (standing ? standing.status === 'cancelled' : subscription.status === 'suspended') {
      ctx.log(`Provider ${provider} says that sub=${resourceId} is ${standing ? 'over' : 'not there'}, resetting directly`);
      await writeEnded({ omega, uid, subscription });
      ctx.log(`Directly cancelled the ${subscription.status} subscription for uid=${uid}`);

      return ctx.respond({ success: true, ended: true });
    }

    // Cancel via the provider. A running plan it does not know is refused here, by the provider
    live = { ...subscription, ...standing };
    await providerModule.cancelAtPeriodEnd({ resourceId, uid, subscription: live, ctx });
  } catch (e) {
    // Nothing is written, or a network blip would fabricate a cancellation. The provider's own
    // words stay in the logs: a client gets one neutral sentence, never an SDK message naming
    // our internals.
    ctx.error(`Failed to cancel subscription via ${provider}: uid=${uid}, sub=${resourceId}, error=${redactTextForLog(e.message)}`);
    return ctx.respond('We could not cancel your subscription right now. Please try again shortly.', { code: 500 });
  }

  // Store cancellation reason/feedback on the order doc
  const orderId = subscription.payment?.orderId;

  if (orderId) {
    const admin = ctx.omega.firebase.admin;

    await admin.firestore().doc(`payments-orders/${orderId}`).set({
      owner: uid,
      requests: {
        cancellation: {
          reason: data.reason || null,
          feedback: data.feedback || null,
          date: stamp(),
        },
      },
    }, { merge: true });

    ctx.log(`Stored cancellation request on payments-orders/${orderId}: reason=${data.reason}`);
  }

  const ended = endsNow(live);

  ctx.log(`Cancel ${ended ? `immediate (${endsNow.why(live)})` : 'scheduled'}: uid=${uid}, provider=${provider}, sub=${resourceId}, reason=${data.reason}`);

  return ctx.respond({ success: true, ended });
};

/**
 * Write a plan that is over at its provider as over here: the user doc, back on basic, and its
 * order in one batch, so that neither goes on calling it a plan that runs.
 */
async function writeEnded({ omega, uid, subscription }) {
  const firestore = omega.firebase.admin.firestore();
  const now = stamp();
  const over = { status: 'cancelled', cancellation: { pending: false, date: now } };
  const orderId = subscription.payment.orderId;

  await mergeAllExisting([
    { ref: firestore.doc(`users/${uid}`), data: { subscription: { ...over, product: account.FREE_PLAN } } },
    ...(orderId ? [{
      ref: firestore.doc(`payments-orders/${orderId}`),
      data: { unified: over, metadata: { updated: now, updatedBy: { event: { name: 'payments/cancel', id: null } } } },
    }] : []),
  ]);
}
