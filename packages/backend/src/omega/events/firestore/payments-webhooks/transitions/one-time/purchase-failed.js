/**
 * Transition: purchase-failed
 * Triggered when a one-time payment fails (invoice.payment_failed with a
 * billing_reason no subscription owns: a MANUAL invoice).
 *
 * It sends, where checkout-declined does not: nobody is watching a manual invoice
 * fail, so this mail is the customer's only notice.
 *
 * The mail is the subscription twin's, sent by that same handler. Its copy still
 * reads one-time: the template branches on the ORDER's type, not the transition.
 */
import path from 'path';
import { loadHandler } from '../../../../../libraries/load-handler.js';

export default async function (context) {
  const { after, order, uid, ctx } = context;

  ctx.log(`Transition [one-time/purchase-failed]: uid=${uid}, orderId=${order?.id}, product=${after?.product?.id}`);

  // Another handler comes through the one loader: an `import` of it re-parses the
  // file (the package names no "type") and prints MODULE_TYPELESS_PACKAGE_JSON
  return loadHandler(path.join(import.meta.dirname, '..', 'subscription', 'payment-failed.js'))(context);
};
