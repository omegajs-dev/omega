/**
 * PayPal refund provider
 * Refunds the most recent payment on a PayPal subscription and cancels it.
 * A one-time purchase is refunded against its order's capture instead.
 *
 * Proration is the same day-based compute Stripe and Chargebee run, over a period we
 * derive: PayPal puts no period dates on a transaction. When the period cannot be
 * derived the refund REFUSES rather than guessing at somebody's money.
 */
const { instanceEnv } = require('../../../../libraries/env.js');
const { FULL_REFUND_DAYS } = require('../../../../libraries/payment/refund-policy.js');

const DAY_MS = 24 * 60 * 60 * 1000;

module.exports = {
  /**
   * Process a refund for a PayPal subscription
   *
   * @param {object} options
   * @param {string} options.resourceId - PayPal subscription ID (e.g., 'I-xxx')
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.ctx - Assistant instance for logging
   * @returns {{ amount: number, currency: string, full: boolean }}
   */
  async processRefund({ resourceId, uid, ctx }) {
    const PayPalLib = require('../../../../libraries/payment/providers/paypal.js');
    const env = instanceEnv(ctx.omega);

    // 1. Get subscription transactions to find the latest payment
    const now = new Date();
    const oneYearAgo = new Date(now);
    oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);

    const transactions = await PayPalLib.request(
      `/v1/billing/subscriptions/${resourceId}/transactions?start_time=${oneYearAgo.toISOString()}&end_time=${now.toISOString()}`,
      { env },
    );

    const completedTransactions = (transactions.transactions || [])
      .filter(t => t.status === 'COMPLETED')
      .sort((a, b) => new Date(b.time) - new Date(a.time));

    if (completedTransactions.length === 0) {
      throw new Error('No completed transactions found for this subscription');
    }

    const latestTransaction = completedTransactions[0];
    const saleId = latestTransaction.id;
    const transactionAmount = parseFloat(latestTransaction.amount_with_breakdown?.gross_amount?.value || '0');
    const currency = latestTransaction.amount_with_breakdown?.gross_amount?.currency_code || 'USD';

    if (transactionAmount <= 0) {
      throw new Error('No refundable amount on the latest transaction');
    }

    // 2. Calculate refund amount
    const transactionDate = new Date(latestTransaction.time);
    const daysSincePayment = (now - transactionDate) / (1000 * 60 * 60 * 24);

    let refundAmount;
    let isFullRefund;

    if (daysSincePayment <= FULL_REFUND_DAYS) {
      refundAmount = transactionAmount;
      isFullRefund = true;
    } else {
      // Prorated: remaining days / total days * amount — the same compute the
      // Stripe and Chargebee providers run, over a period PayPal makes us derive.
      const sub = await PayPalLib.request(`/v1/billing/subscriptions/${resourceId}`, { env });
      const periodEnd = await this.resolvePeriodEnd({ sub, resourceId, periodStart: transactionDate, PayPalLib, ctx });

      const totalDays = (periodEnd - transactionDate) / DAY_MS;

      if (totalDays <= 0) {
        throw new Error(`PayPal billing period for subscription ${resourceId} ends at or before the payment it covers — refusing to prorate`);
      }

      const daysRemaining = Math.max(0, (periodEnd - now) / DAY_MS);

      refundAmount = Math.round((daysRemaining / totalDays) * transactionAmount * 100) / 100;
      isFullRefund = false;
    }

    if (refundAmount <= 0) {
      throw new Error('No refundable amount remaining');
    }

    // 3. Issue the refund against the sale/capture
    await PayPalLib.request(`/v2/payments/captures/${saleId}/refund`, {
      env,
      method: 'POST',
      body: JSON.stringify({
        amount: {
          value: refundAmount.toFixed(2),
          currency_code: currency,
        },
        note_to_payer: 'Subscription refund',
      }),
    });

    ctx.log(`PayPal refund issued: saleId=${saleId}, amount=${refundAmount}, full=${isFullRefund}, uid=${uid}`);

    // 4. Cancel the subscription
    try {
      await PayPalLib.request(`/v1/billing/subscriptions/${resourceId}/cancel`, {
        env,
        method: 'POST',
        body: JSON.stringify({ reason: 'Refund requested' }),
      });
      ctx.log(`PayPal subscription cancelled after refund: sub=${resourceId}, uid=${uid}`);
    } catch (e) {
      // Already cancelled — that's fine
      ctx.log(`PayPal subscription cancel after refund failed (may already be cancelled): ${e.message}`);
    }

    return {
      amount: refundAmount,
      currency: currency.toLowerCase(),
      full: isFullRefund,
    };
  },

  /**
   * Process a refund for a PayPal ONE-TIME purchase
   *
   * The money sits on the order's capture, so that is what gets refunded, always in
   * FULL: a one-time purchase buys no billing period to prorate over.
   * @param {object} options
   * @param {string} options.resourceId - PayPal order ID
   * @param {string} options.uid - User's UID (for logging)
   * @param {object} options.order - The payments-orders doc being refunded
   * @param {object} options.ctx - Assistant instance for logging
   * @returns {{ amount: number, currency: string, full: boolean }}
   */
  async processOneTimeRefund({ resourceId, uid, order, ctx }) {
    const PayPalLib = require('../../../../libraries/payment/providers/paypal.js');
    const env = instanceEnv(ctx.omega);

    const paypalOrder = await PayPalLib.request(`/v2/checkout/orders/${resourceId}`, { env });
    const captures = paypalOrder.purchase_units?.[0]?.payments?.captures || [];
    const capture = captures.find(c => c.status === 'COMPLETED');

    if (!capture) {
      throw new Error(`No completed capture found for PayPal order ${resourceId}`);
    }

    const amount = parseFloat(capture.amount?.value || '0');
    const currency = capture.amount?.currency_code || 'USD';

    if (amount <= 0) {
      throw new Error('No refundable amount on this purchase');
    }

    await PayPalLib.request(`/v2/payments/captures/${capture.id}/refund`, {
      env,
      method: 'POST',
      body: JSON.stringify({
        amount: {
          value: amount.toFixed(2),
          currency_code: currency,
        },
        note_to_payer: 'Purchase refund',
      }),
    });

    ctx.log(`PayPal one-time refund issued: captureId=${capture.id}, amount=${amount}, orderId=${order?.id}, uid=${uid}`);

    return {
      amount: amount,
      currency: currency.toLowerCase(),
      full: true,
    };
  },

  /**
   * Resolve the end of the billing period a PayPal payment bought.
   *
   * A cancelled or suspended subscription has no `next_billing_time`, so the period is
   * rebuilt from the payment's date plus the plan's REGULAR billing interval.
   *
   * @param {object} options - Also the `PayPalLib` for the plan lookup, and `resourceId` for the messages and `ctx` for both
   * @param {object} options.sub - The PayPal subscription resource
   * @param {Date} options.periodStart - Start of the period being refunded (the payment's own date)
   * @returns {Promise<Date>} The period end
   * @throws {Error} When the billing period cannot be derived
   */
  async resolvePeriodEnd({ sub, resourceId, periodStart, PayPalLib, ctx }) {
    const nextBilling = sub.billing_info?.next_billing_time;

    if (nextBilling) {
      return new Date(nextBilling);
    }

    if (!sub.plan_id) {
      throw new Error(`PayPal subscription ${resourceId} has no next_billing_time and no plan_id — the billing period cannot be derived`);
    }

    const plan = await PayPalLib.request(`/v1/billing/plans/${sub.plan_id}`, { env: instanceEnv(ctx.omega) });
    const cycle = (plan.billing_cycles || []).find(c => c.tenure_type === 'REGULAR');
    const unit = cycle?.frequency?.interval_unit;
    const count = cycle?.frequency?.interval_count || 1;

    if (!unit) {
      throw new Error(`PayPal plan ${sub.plan_id} exposes no REGULAR billing interval — the billing period cannot be derived`);
    }

    // UTC arithmetic on purpose: the local-time setters shift the period by an
    // hour across a DST boundary, and a billing period is not a wall clock.
    const periodEnd = new Date(periodStart);

    if (unit === 'YEAR') {
      periodEnd.setUTCFullYear(periodEnd.getUTCFullYear() + count);
    } else if (unit === 'MONTH') {
      periodEnd.setUTCMonth(periodEnd.getUTCMonth() + count);
    } else if (unit === 'WEEK') {
      periodEnd.setUTCDate(periodEnd.getUTCDate() + (count * 7));
    } else if (unit === 'DAY') {
      periodEnd.setUTCDate(periodEnd.getUTCDate() + count);
    } else {
      throw new Error(`PayPal plan ${sub.plan_id} uses an unknown billing interval "${unit}" — the billing period cannot be derived`);
    }

    ctx.log(`PayPal period end derived from plan ${sub.plan_id}: ${count} ${unit} after ${periodStart.toISOString()} → ${periodEnd.toISOString()}`);

    return periodEnd;
  },
};
