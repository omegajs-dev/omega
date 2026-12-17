import powertools from 'node-powertools';
import { REMINDER_DELAYS, COLLECTION, STATUS } from '@omega.js/client/modules/abandoned-cart.js';
import account from '../../../helpers/account.js';
import products from '../../../libraries/payment/products.js';

const { User } = account;
const { productById } = products;

/**
 * Abandoned cart reminder cron job
 *
 * Queries payments-carts where status is pending and nextReminderAt has passed,
 * advances or closes each tracker, then sends its escalating email reminder.
 */
export default async ({ ctx, omega, context }) => {
  const admin = omega.firebase.admin;
  const nowUNIX = Math.floor(Date.now() / 1000);

  // Query all pending carts that are due for a reminder
  const snapshot = await admin.firestore()
    .collection(COLLECTION)
    .where('status', '==', STATUS.PENDING)
    .where('nextReminderAt', '<=', nowUNIX)
    .get();

  if (snapshot.empty) {
    ctx.log('No abandoned carts due for reminders');
    return;
  }

  ctx.log(`Processing ${snapshot.size} abandoned cart reminder(s)...`);

  const email = ctx.email;
  let sent = 0;
  let exhausted = 0;
  let skipped = 0;

  for (const doc of snapshot.docs) {
    const data = doc.data();
    const uid = data.owner;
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
        await deferTo(ref, dueAfterActivity, nowUNIX);
        skipped++;
        continue;
      }

      // Fetch user doc for email sending
      const userSnap = await admin.firestore().doc(`users/${uid}`).get();

      if (!userSnap.exists) {
        ctx.log(`User ${uid} not found, marking cart completed`);
        await closeCart(ref, STATUS.COMPLETED, nowUNIX);
        skipped++;
        continue;
      }

      const userDoc = userSnap.data();

      // Belt-and-suspenders: skip if user already has active paid subscription
      if (new User(userDoc).active) {
        ctx.log(`User ${uid} now has active subscription, marking cart completed`);
        await closeCart(ref, STATUS.COMPLETED, nowUNIX);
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
        await closeCart(ref, STATUS.COMPLETED, nowUNIX);
        skipped++;
        continue;
      }

      // Build checkout URL from cart data
      const checkoutUrl = buildCheckoutUrl(omega.project.websiteUrl, data);

      const productName = product.name;
      const brandName = omega.config.brand?.name || '';

      // Move the cart on BEFORE the send: a run that dies between the two costs one
      // reminder, never a repeat, and a write that fails sends nothing
      const nextIndex = reminderIndex + 1;

      // The last reminder leaves the cart exhausted, a status no browser write restarts
      if (nextIndex >= REMINDER_DELAYS.length) {
        await closeCart(ref, STATUS.EXHAUSTED, nowUNIX);
        ctx.log(`Last reminder due for uid=${uid}, cart marked exhausted`);
        exhausted++;
      } else {
        const now = powertools.timestamp(new Date(), { output: 'string' });
        const updatedNowUNIX = powertools.timestamp(now, { output: 'unix' });

        await ref.set({
          reminderIndex: nextIndex,
          nextReminderAt: updatedNowUNIX + REMINDER_DELAYS[nextIndex],
          metadata: {
            updated: {
              timestamp: now,
              timestampUNIX: updatedNowUNIX,
            },
          },
        }, { merge: true });

        ctx.log(`Advanced uid=${uid} to reminder index ${nextIndex}, next at ${updatedNowUNIX + REMINDER_DELAYS[nextIndex]}`);
      }

      // Send reminder email
      ctx.log(`Sending abandoned cart reminder #${reminderIndex + 1} to uid=${uid}, product=${data.productId}`);

      email.send({
        sender: 'marketing',
        to: userDoc,
        template: 'order',
        subject: `Complete your ${brandName} ${productName} checkout`,
        categories: ['order/abandoned-cart', `order/abandoned-cart/reminder-${reminderIndex + 1}`],
        copy: false,
        data: {
          content: { event: 'abandoned-cart' },
          abandonedCart: {
            productId: data.productId,
            productName: productName,
            brandName: brandName,
            type: data.type,
            frequency: data.frequency,
            reminderNumber: reminderIndex + 1,
            totalReminders: REMINDER_DELAYS.length,
            checkoutUrl: checkoutUrl,
          },
        },
      })
        .then(() => ctx.log(`Abandoned cart email sent for uid=${uid}`))
        .catch((e) => ctx.error(`Abandoned cart email failed for uid=${uid}: ${e.message}`));

      sent++;
    } catch (e) {
      ctx.error(`Error processing abandoned cart for uid=${uid}: ${e.message}`, e);
      // Continue to next document
    }
  }

  ctx.log(`Completed! (${sent} sent, ${exhausted} exhausted, ${skipped} skipped)`);
};

/**
 * Push a cart's next reminder out, leaving everything else as it is
 *
 * The reminder is DEFERRED, never spent: the index does not advance, so the
 * shopper still gets reminder #1 if this checkout goes nowhere.
 *
 * @param {object} ref - The cart's document ref
 * @param {number} nextReminderAt - The second the reminder becomes due again
 * @param {number} nowUNIX - The second this run took its snapshot
 */
async function deferTo(ref, nextReminderAt, nowUNIX) {
  const now = powertools.timestamp(new Date(), { output: 'string' });

  await ref.set({
    nextReminderAt: nextReminderAt,
    metadata: {
      updated: {
        timestamp: now,
        timestampUNIX: nowUNIX,
      },
    },
  }, { merge: true });
}

/**
 * Close a cart's reminders at `status`: COMPLETED or EXHAUSTED (@omega.js/client/modules/abandoned-cart.js)
 */
async function closeCart(ref, status, nowUNIX) {
  const now = powertools.timestamp(new Date(), { output: 'string' });

  await ref.set({
    status: status,
    metadata: {
      updated: {
        timestamp: now,
        timestampUNIX: nowUNIX,
      },
    },
  }, { merge: true });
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
