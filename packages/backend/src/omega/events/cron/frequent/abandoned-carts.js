import { REMINDER_DELAYS, COLLECTION, STATUS } from '@omega.js/client/modules/abandoned-cart.js';
import { stamp } from '@omega.js/client/modules/stamp.js';
import { onUnlessOff } from '@omega.js/config/env-when';
import account from '../../../helpers/account.js';
import { mergeExisting } from '../../../libraries/existing-doc.js';
import { brandCurrency } from '../../../libraries/payment/money.js';
import products from '../../../libraries/payment/products.js';
import { sendOrderEmail } from '../../firestore/payments-webhooks/transitions/send-email.js';
import { updateUnmoved } from '../helpers/job-sweep.js';

const { User } = account;
const { productById, resolveUnitAmount } = products;

// How long after it was due a reminder whose send fails is tried again, by every run. After
// that it is left out, and the shopper gets the next one.
const RETRY_FOR_SECONDS = 60 * 60;

const remindersOn = onUnlessOff('payment.cartReminders.enabled');

/**
 * Abandoned cart reminder cron job
 *
 * Queries payments-carts where status is pending and nextReminderAt has passed,
 * advances or closes each tracker, then sends its escalating email reminder and waits for it.
 * With the reminders switched off it closes each due cart and mails nobody.
 */
export default async ({ ctx: jobCtx, omega, context }) => {
  const admin = omega.firebase.admin;
  const nowUNIX = Math.floor(Date.now() / 1000);

  // Query all pending carts that are due for a reminder
  const snapshot = await admin.firestore()
    .collection(COLLECTION)
    .where('status', '==', STATUS.PENDING)
    .where('nextReminderAt', '<=', nowUNIX)
    .get();

  if (snapshot.empty) {
    jobCtx.log('No abandoned carts due for reminders');
    return;
  }

  // Closed, never left due: the switch turned on again would then mail everyone about an old cart
  if (!remindersOn(omega.config)) {
    const closed = await closeDueCarts(snapshot.docs, jobCtx);

    jobCtx.log(`Abandoned cart reminders: disabled (${remindersOn.path} = false), ${closed} due cart(s) closed`);
    return;
  }

  jobCtx.log(`Processing ${snapshot.size} abandoned cart reminder(s)...`);

  let sent = 0;
  let exhausted = 0;
  let skipped = 0;

  for (const doc of snapshot.docs) {
    const data = doc.data();
    const uid = data.owner;
    const ctx = jobCtx.forUser(uid);
    const reminderIndex = data.reminderIndex || 0;
    const ref = doc.ref;

    try {
      // A cart with checkout activity inside its reminder window is not abandoned: the
      // shopper is in the checkout right now. The window is the CURRENT reminder's own
      // delay, so activity restarts the clock that reminder was waiting on.
      const lastActivityAt = data.lastActivityAt || 0;
      const dueAfterActivity = lastActivityAt + REMINDER_DELAYS[reminderIndex];

      if (dueAfterActivity > nowUNIX) {
        ctx.log(`Cart for uid=${uid} had checkout activity ${nowUNIX - lastActivityAt}s ago, deferring reminder #${reminderIndex + 1} to ${dueAfterActivity}`);
        await deferTo(ref, dueAfterActivity);
        skipped++;
        continue;
      }

      // Fetch user doc for email sending
      const userSnap = await admin.firestore().doc(`users/${uid}`).get();

      if (!userSnap.exists) {
        ctx.log(`User ${uid} not found, marking cart completed`);
        await closeCart(ref, STATUS.COMPLETED);
        skipped++;
        continue;
      }

      const userDoc = userSnap.data();

      // Belt-and-suspenders: skip if user already has active paid subscription
      if (new User(userDoc).active) {
        ctx.log(`User ${uid} now has active subscription, marking cart completed`);
        await closeCart(ref, STATUS.COMPLETED);
        skipped++;
        continue;
      }

      // The cart's productId is text its owner wrote, so a product the config does not
      // hold sends nothing: the miss is logged once and the cart closed
      let product;

      try {
        product = productById(data.productId, omega.config, { provider: 'cart', resourceType: COLLECTION, resourceId: uid });
      } catch (e) {
        if (!e.unresolvedProduct) {
          throw e;
        }

        ctx.error(e.message);
        await closeCart(ref, STATUS.COMPLETED);
        skipped++;
        continue;
      }

      // Build checkout URL from cart data
      const checkoutUrl = buildCheckoutUrl(omega.project.websiteUrl, data);

      const brandName = omega.config.brand?.name || '';

      // Move the cart on BEFORE the send, and back when the send fails: a write that fails
      // sends nothing, and a run that dies in between costs one reminder, never a repeat
      const nextIndex = reminderIndex + 1;
      const isLast = nextIndex >= REMINDER_DELAYS.length;
      let moved;
      let done;

      // The last reminder leaves the cart exhausted, a status no browser write restarts
      if (isLast) {
        moved = await closeCart(ref, STATUS.EXHAUSTED);
        done = `Last reminder due for uid=${uid}, cart marked exhausted`;
      } else {
        const updated = stamp();
        const nextReminderAt = updated.timestampUNIX + REMINDER_DELAYS[nextIndex];

        moved = await mergeExisting(ref, {
          reminderIndex: nextIndex,
          nextReminderAt: nextReminderAt,
          metadata: { updated },
        });

        done = `Advanced uid=${uid} to reminder index ${nextIndex}, next at ${nextReminderAt}`;
      }

      // It went with its owner's account since it was read
      if (!moved) {
        ctx.log(`The cart of uid=${uid} is gone, so no reminder goes out`);
        skipped++;
        continue;
      }

      ctx.log(done);

      // Send reminder email
      ctx.log(`Sending abandoned cart reminder #${reminderIndex + 1} to uid=${uid}, product=${data.productId}`);

      try {
        await sendOrderEmail({
          sender: 'marketing',
          template: 'order',
          subject: `Complete your ${brandName} ${product.name} checkout`,
          categories: ['order/abandoned-cart', `order/abandoned-cart/reminder-${reminderIndex + 1}`],
          copy: false,
          userDoc,
          ctx,
          data: {
            content: {
              event: 'abandoned-cart',
              type: data.type,
              unified: {
                product,
                payment: {
                  frequency: data.frequency,
                  // resolveUnitAmount() answers 0 for a term the product has no price for: none is shown
                  unitAmount: resolveUnitAmount(product.id, data.frequency, omega.config) || null,
                  currency: brandCurrency(omega.config),
                },
              },
              _computed: {
                reminderNumber: reminderIndex + 1,
                checkoutUrl,
              },
            },
          },
        });
      } catch (e) {
        ctx.error(`Abandoned cart reminder #${reminderIndex + 1} of uid=${uid} failed: ${e.message}`);

        // Only the cart as this run left it: one that was bought or restarted meanwhile stays
        const back = nowUNIX - data.nextReminderAt < RETRY_FOR_SECONDS && await updateUnmoved({ ref, updateTime: moved.writeTime }, {
          status: STATUS.PENDING,
          reminderIndex: reminderIndex,
          nextReminderAt: data.nextReminderAt,
          'metadata.updated': stamp(),
        });

        if (back) {
          ctx.log(`Moved uid=${uid} back to reminder index ${reminderIndex}, for the next run`);
        }

        continue;
      }

      sent++;
      exhausted += isLast ? 1 : 0;
    } catch (e) {
      ctx.error(`Error processing abandoned cart for uid=${uid}: ${e.message}`, e);
      // Continue to next document
    }
  }

  jobCtx.log(`Completed! (${sent} sent, ${exhausted} exhausted, ${skipped} skipped)`);
};

/**
 * Push a cart's next reminder out, leaving everything else as it is
 *
 * The reminder is DEFERRED, never spent: the index does not advance, so the
 * shopper still gets reminder #1 if this checkout goes nowhere.
 *
 * @param {object} ref - The cart's document ref
 * @param {number} nextReminderAt - The second the reminder becomes due again
 */
async function deferTo(ref, nextReminderAt) {
  await mergeExisting(ref, {
    nextReminderAt: nextReminderAt,
    metadata: { updated: stamp() },
  });
}

/**
 * Close a cart's reminders at `status`: COMPLETED or EXHAUSTED (@omega.js/client/modules/abandoned-cart.js)
 *
 * @returns {Promise<{ writeTime: object }|null>} The write, null for a cart that is gone
 */
function closeCart(ref, status) {
  return mergeExisting(ref, {
    status: status,
    metadata: { updated: stamp() },
  });
}

/**
 * Close every due cart at COMPLETED, the status a later checkout may open again. A close that
 * fails is logged, and the next run takes that cart
 *
 * @param {object[]} docs - The due carts' snapshots
 * @param {object} jobCtx - The job's Context
 * @returns {Promise<number>} How many were closed
 */
async function closeDueCarts(docs, jobCtx) {
  let closed = 0;

  for (const doc of docs) {
    try {
      closed += await closeCart(doc.ref, STATUS.COMPLETED) ? 1 : 0;
    } catch (e) {
      const uid = doc.data().owner;

      jobCtx.forUser(uid).error(`Error closing abandoned cart for uid=${uid}: ${e.message}`, e);
    }
  }

  return closed;
}

/**
 * Build checkout URL from cart data
 */
function buildCheckoutUrl(baseUrl, data) {
  const url = new URL('/payment/checkout', baseUrl);
  url.searchParams.set('product', data.productId);

  if (data.frequency) {
    url.searchParams.set('frequency', data.frequency);
  }

  return url.toString();
}
