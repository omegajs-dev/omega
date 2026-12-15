/**
 * Stripe refund provider
 *
 * Subscriptions: issues a refund for the latest invoice and cancels the
 * subscription immediately. One-time purchases: refunds the payment behind the
 * order's checkout session, in full.
 *
 * Refund amount:
 * - Full refund if the last payment was ≤7 days ago
 * - Prorated refund (based on days remaining in billing period) if >7 days ago
 */
const { instanceEnv } = require('../../../../libraries/env.js');
const { FULL_REFUND_DAYS } = require('../../../../libraries/payment/refund-policy.js');

module.exports = {
  /**
   * Process a refund for a Stripe subscription
   *
   * @param {object} options
   * @param {string} options.resourceId - Stripe subscription ID (e.g., 'sub_xxx')
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.subscription - User's subscription object from Firestore
   * @param {object} options.ctx - Assistant instance for logging
   * @returns {{ amount: number, currency: string, full: boolean }}
   */
  async processRefund({ resourceId, uid, ctx }) {
    const StripeLib = require('../../../../libraries/payment/providers/stripe.js');
    const stripe = StripeLib.init({ env: instanceEnv(ctx.omega) });

    // 1. Retrieve subscription to get latest_invoice
    const sub = await stripe.subscriptions.retrieve(resourceId);

    if (!sub.latest_invoice) {
      throw new Error('No invoice found for this subscription');
    }

    // 2. Retrieve the latest invoice with its payments: the paid one names the
    //    payment intent the money moved through, beside any that failed
    const invoice = await stripe.invoices.retrieve(StripeLib.idOf(sub.latest_invoice), { expand: ['payments'] });
    const paidPayment = (invoice.payments?.data || []).find((entry) => entry.status === 'paid');
    const paymentIntentId = StripeLib.idOf(paidPayment?.payment?.payment_intent);

    if (!paymentIntentId) {
      throw new Error('No payment found for the latest invoice');
    }

    // 3. Calculate refund amount
    const invoicePaidAt = invoice.status_transitions?.paid_at || invoice.created;
    const daysSincePayment = (Date.now() / 1000 - invoicePaidAt) / 86400;
    const invoiceAmount = invoice.amount_paid; // in cents

    if (invoiceAmount <= 0) {
      throw new Error('No refundable amount on the latest invoice');
    }

    let refundAmount;
    let isFullRefund;

    if (daysSincePayment <= FULL_REFUND_DAYS) {
      refundAmount = invoiceAmount;
      isFullRefund = true;
    } else {
      // Prorated: remaining days / total days * amount, over the period the payment
      // bought, which is the subscription item's. The invoice's own period is not it.
      const periodStart = sub.items?.data?.[0]?.current_period_start;
      const periodEnd = sub.items?.data?.[0]?.current_period_end;

      if (!periodStart || !periodEnd) {
        throw new Error(`Stripe subscription ${resourceId} names no current period on its item, so the refund cannot be prorated`);
      }

      const totalDays = (periodEnd - periodStart) / 86400;
      const daysRemaining = Math.max(0, (periodEnd - Date.now() / 1000) / 86400);

      refundAmount = Math.round((daysRemaining / totalDays) * invoiceAmount);
      isFullRefund = false;
    }

    if (refundAmount <= 0) {
      throw new Error('No refundable amount remaining');
    }

    // 4. Issue the refund

    // Idempotency key scoped to the subscription prevents double-refund from
    // a user double-clicking the refund button. Stripe caches the response for
    // 24 hours — any concurrent or repeated refund request for the same sub
    // within that window returns the original refund instead of issuing a new one.
    const refund = await stripe.refunds.create({
      payment_intent: paymentIntentId,
      // A full refund names no amount: the whole payment comes back
      ...(isFullRefund ? {} : { amount: refundAmount }),
      reason: 'requested_by_customer',
    }, {
      idempotencyKey: `omega-refund-${resourceId}`,
    });

    ctx.log(`Stripe refund created: refundId=${refund.id}, amount=${refundAmount}, full=${isFullRefund}, uid=${uid}`);

    // 5. Cancel subscription immediately (if not already canceled)
    //    This triggers customer.subscription.deleted webhook → existing pipeline
    if (sub.status !== 'canceled') {
      await stripe.subscriptions.cancel(resourceId);
      ctx.log(`Stripe subscription cancelled immediately: sub=${resourceId}, uid=${uid}`);
    }

    return {
      amount: refundAmount / 100, // convert cents to dollars for response
      currency: refund.currency,
      full: isFullRefund,
    };
  },

  /**
   * Process a refund for a Stripe ONE-TIME purchase
   *
   * The payment behind the order's checkout session is refunded, always in FULL: a
   * one-time purchase buys no billing period to prorate over.
   * @param {object} options
   * @param {string} options.resourceId - Stripe checkout session ID (e.g., 'cs_xxx')
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.order - The payments-orders doc being refunded
   * @param {object} options.ctx - Assistant instance for logging
   * @returns {{ amount: number, currency: string, full: boolean }}
   */
  async processOneTimeRefund({ resourceId, uid, order, ctx }) {
    const StripeLib = require('../../../../libraries/payment/providers/stripe.js');
    const stripe = StripeLib.init({ env: instanceEnv(ctx.omega) });

    const session = await stripe.checkout.sessions.retrieve(resourceId);

    const paymentIntentId = StripeLib.idOf(session.payment_intent);

    if (!paymentIntentId) {
      throw new Error(`No payment found for checkout session ${resourceId}`);
    }

    // No `amount` — the whole charge comes back. The idempotency key scoped to the
    // session prevents a double-refund from a double-clicked button: Stripe caches
    // the response for 24 hours and returns the original refund.
    const refund = await stripe.refunds.create({
      payment_intent: paymentIntentId,
      reason: 'requested_by_customer',
    }, {
      idempotencyKey: `omega-refund-one-time-${resourceId}`,
    });

    ctx.log(`Stripe one-time refund created: refundId=${refund.id}, amount=${refund.amount}, orderId=${order?.id}, uid=${uid}`);

    return {
      amount: refund.amount / 100, // convert cents to dollars for response
      currency: refund.currency,
      full: true,
    };
  },
};
