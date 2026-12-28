import path from 'path';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import loadProvider from '../../../libraries/load-provider.js';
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

    ctx.log(`Processing dispute ${alertId}: provider=${provider}, amount=${alert.amount}, card=****${alert.card.last4}, date=${alert.transactionDate}, chargeId=${alert.chargeId || 'none'}, paymentIntentId=${alert.paymentIntentId || 'none'}`);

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
    await disputeRef.set({
      status: 'resolved',
      ...whatWasDone(match, result),
      metadata: {
        completed: now,
      },
    }, { merge: true });

    // Send email alert — awaited, because the dispute doc records its outcome. No
    // testing-mode gate: the mailer's own seam captures a testing send instead of
    // delivering it.
    const emailStatus = await sendDisputeEmail({ alert, match, result, alertId, ctx });
    await disputeRef.set({ actions: { email: emailStatus } }, { merge: true });

    ctx.log(`Dispute ${alertId} resolved: refund=${result.refundStatus}, cancel=${result.cancelStatus}`);
  } catch (e) {
    ctx.error(`Dispute ${alertId} failed:`, redactTextForLog(e));

    const reason = e.message || String(e);

    // With what was done before it failed: the alert's next delivery is taken again unless the
    // record says that the money went back
    await disputeRef.set({
      status: 'failed',
      error: reason,
      ...(result && whatWasDone(match, result)),
    }, { merge: true });

    // Once the failure is written, so a mail that fails too never hides it
    const emailStatus = await sendDisputeEmail({ alert: dispute.alert, match, result, reason: redactTextForLog(reason), alertId, ctx });
    await disputeRef.set({ actions: { email: emailStatus } }, { merge: true });
  }
};

/** The part of the dispute's record that says what processDispute() did, however the run ends. */
function whatWasDone(match, result) {
  return {
    match: {
      invoiceId: match.invoiceId || null,
      subscriptionId: match.subscriptionId || null,
      customerId: match.customerId,
      uid: match.uid || null,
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
