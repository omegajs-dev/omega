// The account's purchase history: ONE request for each person, read by both the
// Orders list and the Refund form.
//
// `payments-orders` is admin-only to clients and a one-time purchase writes
// nothing to `users/{uid}`, so the browser has no way to see one except through
// this route.
import omega from '@omega.js/web/runtime';

// Whose history was asked for last, `{ uid, rows }`, or null. Two sections ask for the
// same one in the same breath: the account page loads every section's data at once.
let asked = null;

// The order the customer picked "Request a refund" on, held from the click in
// the Orders list until the Refund section is on screen. A section cannot write
// into another section's controls while it is still `d-none`, and the two must
// not learn each other's DOM: this is the whole handoff.
let refundIntent = null;

/**
 * This person's orders, newest first. The account can change while the answer is on its way,
 * so a section asks whether it still shows this person before it draws them.
 *
 * @param {string} uid - The account a section is drawn for
 * @param {object} [options]
 * @param {boolean} [options.refresh] - Ask the server again (after a refund went through)
 * @returns {Promise<object[]>} The order summaries the route hands back
 */
export async function fetchOrders(uid, { refresh = false } = {}) {
  if (refresh || asked?.uid !== uid) {
    asked = { uid, rows: fetchRows() };
  }

  const mine = asked;

  try {
    return await mine.rows;
  } catch (error) {
    // A failed history is not a page failure: the sections that read it say so
    // themselves, and the next call asks again. A newer question stays.
    if (asked === mine) {
      asked = null;
    }

    throw error;
  }
}

// A brand with no backend sells nothing: there are none, and nobody is asked
async function fetchRows() {
  // A section can be drawn from a saved account while the page still holds the person before,
  // and a call made then is refused
  await omega.auth.getUser();

  const response = omega.config.backend && await omega.request(`${omega.getApiUrl()}/omega/user/orders`, {
    method: 'GET',
    timeout: 30000,
    tries: 2,
  });

  return response?.orders || [];
}

/**
 * The orders the backend's refund lane would accept, newest first.
 *
 * `refundable` is the BACKEND's answer (libraries/payment/refund-policy.js), so
 * a button offered here is a refund that route takes.
 *
 * @param {object[]} orders - The summaries fetchOrders() handed back
 * @returns {object[]}
 */
export function refundableOrders(orders) {
  return (orders || []).filter((order) => order.refundable === true);
}

/**
 * Remember which order the customer wants refunded.
 *
 * @param {string} orderId - The order id
 */
export function requestRefundFor(orderId) {
  refundIntent = orderId;
}

/**
 * Take the pending refund pick, if there is one. Reading it clears it: the
 * choice belongs to the click that made it, never to the next visit.
 *
 * @returns {string|null}
 */
export function takeRefundRequest() {
  const orderId = refundIntent;

  refundIntent = null;

  return orderId;
}
