import { summarize } from '../../../libraries/payment/order-summary.js';

/**
 * GET /user/orders - The caller's own purchase history
 *
 * A one-time purchase writes NOTHING to users/{uid} and `payments-orders` is admin-only
 * to clients (firestore.rules), so this is the only way a browser sees one. It reads
 * through the admin SDK, past the rules: the ownership check and the `owner` filter
 * below are the whole authorization.
 */
export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Get target UID
  const uid = data.uid;

  // Require admin to view other users' orders
  if (uid !== user.auth.uid && !user.roles.admin) {
    return ctx.respond('Admin required', { code: 403 });
  }

  // The lines from here on name the account acted on, not an admin who acts on it
  ctx = ctx.forUser(uid);

  // ONE equality filter, then the sort and the cut in JS: ordering in the query would
  // need a composite index every brand has to deploy, for a handful of documents per
  // account
  const snapshot = await admin.firestore()
    .collection('payments-orders')
    .where('owner', '==', uid)
    .get();

  const orders = snapshot.docs
    .map((doc) => summarize(doc.id, doc.data()))
    .sort((a, b) => b.date.timestampUNIX - a.date.timestampUNIX)
    .slice(0, data.limit);

  ctx.log(`Orders for uid=${uid}: ${orders.length} of ${snapshot.size}`);

  return ctx.respond({ orders });
};
