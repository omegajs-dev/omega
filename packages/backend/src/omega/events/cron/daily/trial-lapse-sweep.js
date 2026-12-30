import path from 'path';
import { stamp } from '@omega.js/client/modules/stamp.js';
import account from '../../../helpers/account.js';
import { redactTextForLog } from '../../../helpers/log-redaction.js';
import loadProvider from '../../../libraries/load-provider.js';
import { deliverConversion, delivered } from '../../../libraries/analytics/conversions.js';
import { buildAttributionContext, buildIdentity } from '../../../libraries/analytics/match-data.js';
import liveSubscription from '../../../libraries/payment/live-subscription.js';
import { isNewerThanSweep, resolveTrialOutcomeConversion } from '../helpers/trial-lapse-sweep.js';

const PROVIDERS_DIR = path.join(import.meta.dirname, '../../../libraries/payment/providers');

// The candidate window. GRACE: webhook lag at trial end is normal and PayPal's stored
// expiry is an ESTIMATE, so acting at once would cancel a subscription the provider
// is about to confirm. FLOOR: without one, every trial ever claimed is re-examined
// for the life of the brand.
const GRACE_SECONDS = 24 * 60 * 60;
const FLOOR_SECONDS = 30 * 24 * 60 * 60;

// Bounded per run. The window keeps the set small on its own; this is the ceiling.
const SWEEP_LIMIT = 200;

/**
 * Trial lapse sweep: the backstop for a missed trial-end webhook, which leaves a
 * user on a paid product never paid for (`trial.claimed` never says "converted").
 * Every candidate is CONFIRMED against live provider state before a write, never
 * inferred from dates: active stamps `trial.outcome` converted and nothing else;
 * gone or cancelled resets to basic, stamps lapsed and ends its order too; dunning waits
 * for the next run. Each write re-reads in a transaction so a newer webhook is never clobbered.
 *
 * No email is sent from here. The outcome is reported through `deliverConversion`,
 * the only signal PayPal ever gives (it fires no trial-end event); the guard against
 * double-counting is `resolveTrialOutcomeConversion()` (../helpers/trial-lapse-sweep.js).
 */
export default async ({ ctx: jobCtx, omega, context }) => {
  const admin = omega.firebase.admin;

  // The read stamp: any subscription write newer than this landed AFTER our snapshot,
  // which means a webhook has since spoken and this sweep's answer is stale.
  const now = stamp();
  const sweepReadUNIX = now.timestampUNIX;

  const ceilingUNIX = now.timestampUNIX - GRACE_SECONDS;
  const floorUNIX = now.timestampUNIX - FLOOR_SECONDS;

  jobCtx.log(`Checking for lapsed trials (expired between ${floorUNIX} and ${ceilingUNIX})...`);

  const snapshot = await admin.firestore()
    .collection('users')
    .where('subscription.trial.claimed', '==', true)
    .where('subscription.status', '==', 'active')
    .where('subscription.trial.expires.timestampUNIX', '>=', floorUNIX)
    .where('subscription.trial.expires.timestampUNIX', '<=', ceilingUNIX)
    .limit(SWEEP_LIMIT)
    .get();

  if (snapshot.empty) {
    jobCtx.log('No expired trials to check');
    return;
  }

  jobCtx.log(`Sweeping ${snapshot.size} expired trial(s)...`);

  let lapsed = 0;
  let converted = 0;
  let skipped = 0;
  let failed = 0;

  // What each outcome reports, waited for once every candidate is through
  const reports = [];

  for (const doc of snapshot.docs) {
    const uid = doc.id;
    const ctx = jobCtx.forUser(uid);

    // Per-candidate isolation, like the runner's per-job isolation: one user whose
    // provider is unreachable must not cost every user behind them in the batch.
    try {
      const sub = doc.data().subscription || {};

      // Already answered — the outcome is stamped once and never revisited
      if (sub.trial?.outcome) {
        ctx.log(`skip ${uid}: trial already stamped ${sub.trial.outcome}`);
        skipped++;
        continue;
      }

      // Nothing to lapse — basic IS the lapsed end state
      if (sub.product?.id === 'basic') {
        ctx.log(`skip ${uid}: already on basic`);
        skipped++;
        continue;
      }

      const provider = sub.payment?.provider;
      const resourceId = sub.payment?.resourceId;

      if (!provider || !resourceId) {
        ctx.log(`skip ${uid}: no provider to confirm with (provider=${provider || 'null'}, resourceId=${resourceId || 'null'})`);
        skipped++;
        continue;
      }

      let library;

      try {
        library = loadProvider(PROVIDERS_DIR, provider);
      } catch (e) {
        ctx.warn(`skip ${uid}: unknown provider library '${provider}' — nothing can confirm this trial`);
        skipped++;
        continue;
      }

      // Ask the provider. Its answer is the only thing this sweep acts on — a fetch
      // that cannot answer throws rather than handing back anything older.
      let live;

      try {
        live = await liveSubscription(library, resourceId, { admin, ctx, config: omega.config });
      } catch (e) {
        // A lookup behind the subscription that missed (PayPal's plan) is not the
        // subscription gone: it fails this candidate like any other broken record
        if (e.notFound) {
          throw e;
        }

        // A provider that cannot answer is not a provider saying "cancelled": it waits
        // for the next run rather than fabricating a cancellation.
        ctx.warn(`skip ${uid}: provider ${provider} could not confirm ${resourceId} (${redactTextForLog(e.message)}), retrying next run`);
        skipped++;
        continue;
      }

      const gone = !live;
      const liveStatus = gone ? null : library.toUnifiedSubscription(live, { config: omega.config, ctx }).status;

      let outcome;

      if (!gone && liveStatus === 'active') {
        outcome = 'converted';
      } else if (gone || liveStatus === 'cancelled') {
        outcome = 'lapsed';
      } else {
        // Dunning (suspended): the provider still holds the subscription and is still
        // trying. Neither outcome is true yet, so nothing is stamped and the next run
        // asks again.
        ctx.log(`skip ${uid}: provider ${provider} reports ${liveStatus} — no outcome yet`);
        skipped++;
        continue;
      }

      // The trial converted into a paid subscription: stamp the outcome and touch
      // NOTHING else — the subscription the user is paying for is correct as it is.
      // A lapse writes the same end state the cancel route does for a subscription
      // gone from the provider: cancelled, back on basic, nothing pending.
      const over = { status: 'cancelled', cancellation: { pending: false, date: now } };
      const write = outcome === 'converted'
        ? { subscription: { trial: { outcome: 'converted' } } }
        : { subscription: { ...over, product: account.FREE_PLAN, trial: { outcome: 'lapsed' } } };

      // Re-read and write in ONE transaction: the snapshot above is from the top of the
      // run, and a webhook's write since then is the newer truth the sweep must never
      // clobber. A separate read and set would miss one landing BETWEEN them.
      const result = await admin.firestore().runTransaction(async (transaction) => {
        const fresh = await transaction.get(doc.ref);
        const freshSub = fresh.data()?.subscription || {};
        const freshStampUNIX = freshSub.payment?.updatedBy?.date?.timestampUNIX || 0;

        if (isNewerThanSweep(freshStampUNIX, sweepReadUNIX)) {
          return { skipped: `a newer subscription write landed (updatedBy=${freshStampUNIX} >= read=${sweepReadUNIX})` };
        }

        if (freshSub.status !== 'active' || freshSub.trial?.outcome) {
          return { skipped: `no longer a candidate (status=${freshSub.status}, outcome=${freshSub.trial?.outcome || 'null'})` };
        }

        // Read before the write, so an order nobody could read leaves the candidate for the next run
        const orderId = freshSub.payment?.orderId;
        const orderRef = orderId ? admin.firestore().doc(`payments-orders/${orderId}`) : null;
        const order = orderRef ? (await transaction.get(orderRef)).data() : null;

        transaction.set(doc.ref, write, { merge: true });

        // With the record, or the person's list of orders calls the plan active for good
        if (outcome === 'lapsed' && order) {
          transaction.set(orderRef, {
            unified: over,
            metadata: { updated: now, updatedBy: { event: { name: 'cron/daily/trial-lapse-sweep', id: null } } },
          }, { merge: true });
        }

        return { userData: fresh.data() || {}, order, sub: freshSub };
      });

      if (result.skipped) {
        ctx.log(`skip ${uid}: ${result.skipped}`);
        skipped++;
        continue;
      }

      if (outcome === 'converted') {
        ctx.log(`convert ${uid}: provider ${provider} reports the subscription is active, trial.outcome=converted`);
        reports.push(trackOutcome({ outcome, uid, ...result, omega, ctx }));
        converted++;
        continue;
      }

      ctx.log(`lapse ${uid}: provider ${provider} reports ${gone ? 'the subscription is gone' : liveStatus}, reset to basic, trial.outcome=lapsed`);
      reports.push(trackOutcome({ outcome, uid, ...result, omega, ctx }));
      lapsed++;
    } catch (e) {
      ctx.error(`Failed to sweep ${uid}: ${redactTextForLog(e.message)}`);
      failed++;
    }
  }

  await Promise.all(reports);

  jobCtx.log(`Completed! (${lapsed} lapsed, ${converted} converted, ${skipped} skipped, ${failed} failed)`);
};

/**
 * Report a trial outcome this sweep decided. It never rejects at the sweep.
 * @param {object} options
 * @param {string} options.outcome - 'converted' | 'lapsed'
 * @param {string} options.uid - The owner
 * @param {object} options.userData - The user doc (attribution + match data)
 * @param {object|null} [options.order] - The trial's order: the tracking answer, the person's own without one
 * @param {object} options.sub - The subscription as it stood before the write
 * @param {object} options.omega - The Omega instance
 * @param {object} options.ctx - The event context
 * @returns {Promise<void>} Ends once each platform has answered
 */
async function trackOutcome({ outcome, uid, userData, order, sub, omega, ctx }) {
  try {
    const conversion = resolveTrialOutcomeConversion(sub, outcome);

    if (!conversion) {
      ctx.log(`skip analytics ${uid}: the term has moved past the trial end (expires=${sub.expires?.timestampUNIX || 'null'}, trial.expires=${sub.trial?.expires?.timestampUNIX || 'null'})`);
      return;
    }

    await delivered(deliverConversion({
      ...conversion,
      attribution: buildAttributionContext(userData.attribution),
      // The whole doc, read by the ONE match reader
      identity: buildIdentity({ uid: uid, user: userData }),
      trackingConsent: (order || userData).trackingConsent,
      ctx: ctx,
      omega: omega,
    }));
  } catch (e) {
    ctx.error(`Trial outcome tracking failed for ${uid}: ${e.message}`, e);
  }
}
