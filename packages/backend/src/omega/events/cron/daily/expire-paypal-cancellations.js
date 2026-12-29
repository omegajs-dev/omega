import { stamp } from '@omega.js/client/modules/stamp.js';
import { mergeAllExisting } from '../../../libraries/existing-doc.js';
import transitions from '../../firestore/payments-webhooks/transitions/index.js';

/**
 * Expire PayPal pending cancellations. PayPal cancels at once and fires NO webhook at
 * period end, so the user stays active with cancellation.pending=true until this cron
 * cancels them once the paid period is over.
 *
 * The user doc and payments-orders/{orderId} (its `unified` mirror is what handlers
 * and the UI read) land together in one batch. A webhook may write between the read
 * and the write: anything stamped after this run's read is the newer truth, and the
 * cron stands down.
 */
export default async ({ ctx: jobCtx, omega, context }) => {
  const admin = omega.firebase.admin;

  const now = stamp();

  // The read stamp: any payment write newer than this landed AFTER this run's snapshot
  const sweepReadUNIX = now.timestampUNIX;

  jobCtx.log('Checking for expired PayPal pending cancellations...');

  let processed = 0;
  let skipped = 0;

  await omega.utilities.iterateCollection(async (batch, index) => {
    for (const doc of batch.docs) {
      const uid = doc.id;
      const ctx = jobCtx.forUser(uid);

      // Re-read: the batch snapshot above may be many writes old by the time this
      // candidate's turn comes, and the doc in hand is the one being written to
      const fresh = await doc.ref.get();
      const data = fresh.data() || {};
      const sub = data.subscription;

      // Double-check: skip if expires is in the future
      if (!sub?.expires?.timestampUNIX || sub.expires.timestampUNIX > now.timestampUNIX) {
        ctx.log(`skip ${uid}: expires=${sub?.expires?.timestamp || 'null'} is still in the future (now=${now.timestamp})`);
        skipped++;
        continue;
      }

      // The candidate may have been answered since the snapshot — by a webhook, or by
      // the user re-subscribing. Only the two facts the query selected on are checked:
      // the status the cron would write, and the pending flag it would clear.
      if (sub.status === 'cancelled' || sub.cancellation?.pending !== true) {
        ctx.log(`skip ${uid}: no longer a pending cancellation (status=${sub.status}, pending=${sub.cancellation?.pending})`);
        skipped++;
        continue;
      }

      // A subscription written after this run's read is the newer truth
      const subUpdatedUNIX = sub.payment?.updatedBy?.date?.timestampUNIX || 0;

      if (subUpdatedUNIX > sweepReadUNIX) {
        ctx.log(`skip ${uid}: a newer subscription write landed (updatedBy=${subUpdatedUNIX} > read=${sweepReadUNIX})`);
        skipped++;
        continue;
      }

      const orderId = sub.payment?.orderId || null;
      let orderSnap = null;

      if (orderId) {
        orderSnap = await admin.firestore().doc(`payments-orders/${orderId}`).get();

        // Same guard on the order, the same way the webhook trigger applies it
        const orderUpdatedUNIX = orderSnap.exists ? (orderSnap.data()?.metadata?.updated?.timestampUNIX || 0) : 0;

        if (orderUpdatedUNIX > sweepReadUNIX) {
          ctx.log(`skip ${uid}: a newer webhook already wrote payments-orders/${orderId} (updated=${orderUpdatedUNIX} > read=${sweepReadUNIX})`);
          skipped++;
          continue;
        }

        if (!orderSnap.exists) {
          ctx.warn(`expire ${uid}: payments-orders/${orderId} does not exist — the subscription expires, but there is no order record to mirror it onto`);
        }
      } else {
        ctx.warn(`expire ${uid}: subscription carries no orderId — nothing mirrors this expiry on the order side, and the order-level staleness guard cannot run`);
      }

      ctx.log(`expire ${uid}: expires=${sub.expires.timestamp}, product=${sub.product?.id}, provider=${sub.payment?.provider}, orderId=${orderId || 'null'}`);

      // Snapshot the before state for transition detection
      const before = { ...sub };

      // Build the after state — transition to cancelled
      const after = {
        ...sub,
        status: 'cancelled',
        cancellation: {
          ...sub.cancellation,
          pending: false,
        },
      };

      // The user doc and the order move TOGETHER, and each is written as the DELTA this
      // cron owns — never the whole map read from a snapshot, which would restore every
      // other field to the value it had at read time and undo a concurrent write.
      const changes = [{
        ref: doc.ref,
        data: {
          subscription: {
            status: 'cancelled',
            cancellation: { pending: false },
          },
        },
      }];

      if (orderSnap?.exists) {
        changes.push({
          ref: orderSnap.ref,
          data: {
            unified: {
              status: 'cancelled',
              cancellation: { pending: false },
            },
            metadata: {
              updated: now,
              updatedBy: {
                event: {
                  name: 'cron/daily/expire-paypal-cancellations',
                  id: null,
                },
              },
            },
          },
        });
      }

      const written = await mergeAllExisting(changes);

      if (!written.includes(doc.ref.path)) {
        ctx.log(`skip ${uid}: the account was deleted meanwhile`);
        skipped++;
        continue;
      }

      ctx.log(`expire ${uid}: Updated status=cancelled, cancellation.pending=false${orderSnap?.exists ? ` (and payments-orders/${orderId})` : ''}`);

      // Detect and dispatch transition (should fire 'subscription-cancelled')
      const transitionName = transitions.detectTransition('subscription', before, after, null);

      if (transitionName) {
        ctx.log(`expire ${uid}: Transition detected: subscription/${transitionName}`);

        // Build minimal order context for the handler
        const order = {
          id: orderId,
          type: 'subscription',
          owner: uid,
          provider: 'paypal',
          resourceId: sub.payment?.resourceId || null,
          unified: after,
        };

        transitions.dispatch(transitionName, 'subscription', {
          before,
          after,
          order,
          uid,
          userDoc: data,
          ctx,
        });
      } else {
        ctx.log(`expire ${uid}: No transition detected (before.status=${before.status}, after.status=${after.status})`);
      }

      processed++;
    }
  }, {
    collection: 'users',
    where: [
      { field: 'subscription.payment.provider', operator: '==', value: 'paypal' },
      { field: 'subscription.cancellation.pending', operator: '==', value: true },
    ],
    batchSize: 5000,
    log: true,
  });

  jobCtx.log(`Completed! Processed=${processed}, Skipped=${skipped}`);
};
