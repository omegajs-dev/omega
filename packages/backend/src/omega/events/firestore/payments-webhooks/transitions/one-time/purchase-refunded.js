/**
 * Transition: purchase-refunded
 * Triggered when a one-time purchase is refunded (charge.refunded with no
 * subscription and no invoice).
 *
 * Webhook-driven, so it fires however the refund originated. `refundDetails` is the
 * provider library's getRefundDetails(), unified as { amount, currency, reason }.
 *
 * The mail is the subscription twin's (subscription/payment-refunded.js), sent by
 * that same handler; only the log line names the one-time lane.
 */
import path from 'path';
import { loadHandler } from '../../../../../libraries/load-handler.js';

export default async function (context) {
  const { after, order, uid, ctx, refundDetails } = context;

  ctx.log(`Transition [one-time/purchase-refunded]: uid=${uid}, orderId=${order?.id}, product=${after?.product?.id}, amount=${refundDetails?.amount || 'unknown'} ${refundDetails?.currency || 'USD'}, reason=${refundDetails?.reason || 'none'}`);

  // Another handler comes through the one loader: an `import` of it re-parses the
  // file (the package names no "type") and prints MODULE_TYPELESS_PACKAGE_JSON
  return loadHandler(path.join(import.meta.dirname, '..', 'subscription', 'payment-refunded.js'))(context);
};
