/**
 * GET /payments/orders - List the orders of every account, or read one by its id
 * Admin-only. Answers the summary the buyer sees on GET /user/orders, with the owner and
 * the payment service's own id beside it: no address, no IP, nothing that service sent.
 * One person's orders are GET /user/orders with their uid.
 */
import { requireAdmin } from '../../../helpers/guards.js';
import { summarize } from '../../../libraries/payment/order-summary.js';

export default async ({ ctx, omega, user, data }) => {
  requireAdmin(user);

  // Single order by ID
  if (data.id) {
    const doc = await omega.utilities.getExisting('payments-orders', data.id, 'Order');

    return ctx.respond({ success: true, order: forAdmin({ ...doc.data(), id: doc.id }) });
  }

  // List orders, newest first
  const { docs, nextCursor } = await omega.utilities.listDocs('payments-orders', {
    query: (records) => records.orderBy('metadata.created.timestampUNIX', 'desc'),
    limit: data.limit,
    startAfter: data.startAfter,
  });
  const orders = docs.map(forAdmin);

  return ctx.respond({
    success: true,
    orders,
    count: orders.length,
    nextCursor,
  });
};

/** An order as an admin reads it. */
function forAdmin(order) {
  return {
    ...summarize(order.id, order),
    owner: order.owner || null,
    resourceId: order.resourceId || null,
  };
}
