const { COLLECTION, STATUS } = require('@omega.js/client/modules/abandoned-cart.js');

/**
 * The payment pipeline's one cart write: a completed purchase closes the owner's open
 * abandoned cart (docs/backend/payment-system.md § Abandoned cart reminders).
 */

/**
 * Close the owner's open abandoned cart, in one transaction. A missing cart or one
 * already completed takes no write, so no event creates a cart and a second run of
 * one event writes nothing. A failure is logged and never fails the payment event.
 *
 * @param {object} options
 * @param {object} options.admin - The Admin SDK
 * @param {string} options.uid - The cart's owner
 * @param {string} options.now - The event's timestamp string
 * @param {number} options.nowUNIX - The event's timestamp in seconds
 * @param {object} options.ctx - The trigger's context, for the log
 */
async function closeOpenCart({ admin, uid, now, nowUNIX, ctx }) {
  const ref = admin.firestore().doc(`${COLLECTION}/${uid}`);

  try {
    const closed = await admin.firestore().runTransaction(async (transaction) => {
      const cart = await transaction.get(ref);

      if (!cart.exists || cart.data().status === STATUS.COMPLETED) {
        return false;
      }

      transaction.update(ref, {
        status: STATUS.COMPLETED,
        'metadata.updated': { timestamp: now, timestampUNIX: nowUNIX },
      });
      return true;
    });

    if (closed) {
      ctx.log(`Updated ${COLLECTION}/${uid}: status=completed`);
    }
  } catch (e) {
    ctx.error(`Failed to update ${COLLECTION}/${uid}: ${e.message}`);
  }
}

module.exports = { closeOpenCart };
