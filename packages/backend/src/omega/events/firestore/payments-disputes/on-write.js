import path from 'path';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import { isAccountGone } from '../../../libraries/auth-user.js';
import loadProvider from '../../../libraries/load-provider.js';
import { moneyOf } from '../../../libraries/payment/money.js';
import { storeWithoutPerson } from '../../../libraries/person/erase.js';
import { takeJob } from '../../../libraries/take-job.js';
import { stamp } from '@omega.js/client/modules/stamp.js';
import { sendDisputeEmail } from './send-dispute-email.js';

/**
 * Firestore trigger: payments-disputes/{alertId} onWrite
 *
 * Processes pending dispute alerts:
 * 1. Loads the provider module for the alert's payment provider
 * 2. Searches for the matching charge via provider.searchAndMatch()
 * 3. Issues refund + cancels subscription via provider.processDispute()
 * 4. Sends email alert to brand contact, for a run that failed too
 * 5. Updates dispute document with results
 */
export default async ({ ctx, context, change }) => {
  const omega = ctx.omega;
  const admin = omega.firebase.admin;

  // Short-circuit: deleted doc or non-pending status
  if (change.after.data()?.status !== 'pending') {
    return;
  }

  const alertId = context.params.alertId;
  const disputeRef = admin.firestore().doc(`payments-disputes/${alertId}`);

  const dispute = await takeJob(admin, disputeRef);

  if (!dispute) {
    ctx.log(`Dispute ${alertId}: another run has it`);
    return;
  }

  // Outside the try: the mail of a run that fails late says what was found and done before it
  let match = null;
  let result = null;

  try {
    const alert = dispute.alert;
    const provider = alert.provider || 'stripe';

    ctx.log(`Processing dispute ${alertId}: provider=${provider}, amount=${moneyOf(alert)}, card=****${alert.card.last4}, date=${alert.transactionDate}, chargeId=${alert.chargeId || 'none'}, paymentIntentId=${alert.paymentIntentId || 'none'}`);

    // Load the provider module
    let providerModule;
    try {
      providerModule = loadProvider(path.join(import.meta.dirname, 'providers'), provider);
    } catch (e) {
      throw new Error(`Unsupported dispute provider: ${provider}`);
    }

    // Search for the matching charge
    match = await providerModule.searchAndMatch(alert, ctx);

    // The alert names nobody, the charge it is about does
    ctx = ctx.forUser(match?.uid);

    const now = stamp();

    if (!match) {
      // No matching charge found
      await disputeRef.set({
        status: 'no-match',
        match: null,
        actions: {
          refund: 'skipped',
          cancel: 'skipped',
          email: 'pending',
        },
        metadata: {
          completed: now,
        },
      }, { merge: true });

      ctx.log(`Dispute ${alertId}: no matching charge found`);

      // Still send email to alert brand about unmatched dispute. No testing-mode
      // gate: the mailer's own seam captures a testing send instead of delivering
      // it.
      const emailStatus = await sendDisputeEmail({ alert, match: null, result: null, alertId, ctx });
      await disputeRef.set({ actions: { email: emailStatus } }, { merge: true });

      return;
    }

    // Process refund and cancel
    result = await providerModule.processDispute(match, alert, ctx);

    // Update dispute document with results
    await storeOutcome({
      ctx,
      ref: disputeRef,
      dispute,
      uid: match.uid,
      outcome: {
        status: 'resolved',
        ...whatWasDone(match, result),
        metadata: {
          completed: now,
        },
      },
    });

    // Send email alert — awaited, because the dispute doc records its outcome. No
    // testing-mode gate: the mailer's own seam captures a testing send instead of
    // delivering it.
    const emailStatus = await sendDisputeEmail({ alert, match, result, alertId, ctx });
    await disputeRef.set({ actions: { email: emailStatus } }, { merge: true });

    ctx.log(`Dispute ${alertId} resolved: refund=${result.refundStatus}, cancel=${result.cancelStatus}`);
  } catch (e) {
    ctx.error(`Dispute ${alertId} failed:`, redactTextForLog(e));

    // A service's refusal can quote the address it refused
    const reason = redactTextForLog(e.message || String(e));

    // With what was done before it failed: the alert's next delivery is taken again unless the
    // record says that the money went back
    await storeOutcome({
      ctx,
      ref: disputeRef,
      dispute,
      uid: match?.uid,
      outcome: {
        status: 'failed',
        error: reason,
        owner: match?.uid || null,
        ...(result && whatWasDone(match, result)),
      },
    });

    // Once the failure is written, so a mail that fails too never hides it
    const emailStatus = await sendDisputeEmail({ alert: dispute.alert, match, result, reason, alertId, ctx });
    await disputeRef.set({ actions: { email: emailStatus } }, { merge: true });
  }
};

/**
 * Store how a run ended. The dispute of somebody whose account is gone is stored without them:
 * the deletion has been here before, and nobody would take them out of it again.
 */
async function storeOutcome({ ctx, ref, dispute, uid, outcome }) {
  if (uid && await isGone({ ctx, uid })) {
    ctx.log(`Dispute ${ref.id}: the account of ${uid} is gone, so its record is kept without the person`);
    await storeWithoutPerson({ omega: ctx.omega, ref, stored: dispute, outcome });
    return;
  }

  await ref.set(outcome, { merge: true });
}

/** Whether the account is gone. No answer is no proof, and what was done is stored all the same. */
async function isGone({ ctx, uid }) {
  const { admin } = ctx.omega.firebase;

  try {
    return await isAccountGone(admin, uid, await admin.firestore().doc(`users/${uid}`).get());
  } catch (e) {
    ctx.error(`Could not ask whether the account of ${uid} is gone:`, redactTextForLog(e));
    return false;
  }
}

/** Whose the dispute is and what processDispute() did, for its record, however the run ends. */
function whatWasDone(match, result) {
  return {
    owner: match.uid || null,
    match: {
      invoiceId: match.invoiceId || null,
      subscriptionId: match.subscriptionId || null,
      customerId: match.customerId,
      email: match.email || null,
      chargeId: match.chargeId,
      refundId: result.refundId || null,
      amountRefunded: result.amountRefunded || null,
      currency: result.currency || null,
    },
    actions: {
      refund: result.refundStatus,
      cancel: result.cancelStatus,
      email: 'pending',
    },
    errors: result.errors,
  };
}
