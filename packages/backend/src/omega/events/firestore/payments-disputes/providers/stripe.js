const moment = require('moment');

const { redactTextForLog } = require('../../../../helpers/log-redaction.js');
const StripeLib = require('../../../../libraries/payment/providers/stripe.js');
const { instanceEnv } = require('../../../../libraries/env.js');

/**
 * Stripe dispute provider: searchAndMatch(alert, ctx) finds the charge,
 * processDispute(match, alert, ctx) acts on it.
 *
 * Search charges, never invoices: a paid invoice can carry a null charge field (paid
 * from credit or balance), while a charge always carries the card's last4.
 */

/**
 * Find the Stripe charge matching this dispute alert.
 *
 * If alert.chargeId is present (Chargeblast alert.updated), verify it directly.
 * Otherwise search charges by amount + ±2 day window and match card last4.
 *
 * @param {object} alert - Normalized alert data
 * @param {object} ctx - Assistant instance
 * @returns {object|null} Match details or null
 */
async function searchAndMatch(alert, ctx) {
  const stripe = StripeLib.init({ env: instanceEnv(ctx.omega) });

  // If Chargeblast already gave us the charge ID, verify it directly
  if (alert.chargeId && alert.chargeId.startsWith('ch_')) {
    ctx.log(`Direct charge lookup: ${alert.chargeId}`);

    try {
      const charge = await stripe.charges.retrieve(alert.chargeId, {
        expand: ['customer'],
      });
      return resolveMatchFromCharge({ charge, stripe, ctx });
    } catch (e) {
      ctx.log(`Direct charge lookup failed for ${alert.chargeId}: ${redactTextForLog(e.message)}`);
    }
  }

  // Search charges by amount + date range, match card last4
  const amountCents = Math.round(alert.amount * 100);
  const alertDate = moment.utc(alert.transactionDate);

  if (!alertDate.isValid()) {
    throw new Error(`Invalid transactionDate: ${alert.transactionDate}`);
  }

  const start = alertDate.clone().subtract(2, 'days').unix();
  const end = alertDate.clone().add(2, 'days').unix();

  ctx.log(`Searching charges: amount=${amountCents} cents, range=${moment.unix(start).format('YYYY-MM-DD')} to ${moment.unix(end).format('YYYY-MM-DD')}, last4=${alert.card.last4}`);

  const charges = await stripe.charges.search({
    limit: 100,
    query: `amount:${amountCents} AND created>${start} AND created<${end}`,
  });

  if (!charges.data.length) {
    ctx.log(`No charges found for amount=${amountCents} in date range`);
    return null;
  }

  if (charges.data.length >= 100) {
    ctx.log(`Warning: 100+ charges found, results may be truncated`);
  }

  ctx.log(`Found ${charges.data.length} charge(s), matching last4=${alert.card.last4}`);

  for (const charge of charges.data) {
    const chargeLast4 = charge.payment_method_details?.card?.last4;

    if (!chargeLast4 || chargeLast4 !== alert.card.last4) {
      continue;
    }

    // Fetch the full charge with its customer expanded
    try {
      const fullCharge = await stripe.charges.retrieve(charge.id, {
        expand: ['customer'],
      });
      return resolveMatchFromCharge({ charge: fullCharge, stripe, ctx });
    } catch (e) {
      ctx.log(`Failed to expand charge ${charge.id}: ${redactTextForLog(e.message)}`);
    }
  }

  ctx.log(`No charge matched last4=${alert.card.last4}`);
  return null;
}

/**
 * Issue a refund and cancel the subscription for a matched dispute.
 *
 * @param {object} match - Match details from searchAndMatch
 * @param {object} alert - Normalized alert data
 * @param {object} ctx - Assistant instance
 * @returns {object} Result with statuses
 */
async function processDispute(match, alert, ctx) {
  const stripe = StripeLib.init({ env: instanceEnv(ctx.omega) });

  const amountCents = Math.round(alert.amount * 100);
  const result = {
    refundId: null,
    amountRefunded: null,
    currency: null,
    refundStatus: 'skipped',
    cancelStatus: 'skipped',
    errors: [],
  };

  // Issue full refund
  if (match.chargeId) {
    try {
      // Idempotency key scoped to the charge prevents double-refund when the
      // Firestore trigger fires more than once (retries, re-delivered webhooks,
      // etc.). Stripe caches the response for 24 hours.
      const refund = await stripe.refunds.create({
        charge: match.chargeId,
        amount: amountCents,
      }, {
        idempotencyKey: `omega-dispute-refund-${match.chargeId}`,
      });

      result.refundId = refund.id;
      result.amountRefunded = amountCents;
      result.currency = refund.currency;
      result.refundStatus = 'success';

      ctx.log(`Refund success: refundId=${refund.id}, amount=${amountCents}, charge=${match.chargeId}`);
    } catch (e) {
      result.refundStatus = 'failed';
      result.errors.push(`Refund failed: ${e.message}`);
      ctx.error(`Refund failed for charge ${match.chargeId}: ${redactTextForLog(e.message)}`);
    }
  }

  // Cancel subscription immediately
  // Stripe fires customer.subscription.deleted webhook → existing pipeline handles user doc update
  if (match.subscriptionId) {
    try {
      await stripe.subscriptions.cancel(match.subscriptionId);
      result.cancelStatus = 'success';

      ctx.log(`Subscription cancelled: sub=${match.subscriptionId}`);
    } catch (e) {
      result.cancelStatus = 'failed';
      result.errors.push(`Cancel failed: ${e.message}`);
      ctx.error(`Cancel failed for sub ${match.subscriptionId}: ${redactTextForLog(e.message)}`);
    }
  }

  return result;
}

module.exports = { searchAndMatch, processDispute };

// ---

/**
 * Build a match object from a Stripe charge: its customer expanded, its invoice and
 * that invoice's subscription asked of Stripe by the charge's payment intent.
 *
 * @param {object} options.charge - Stripe charge with its customer expanded
 * @param {object} options.stripe - Stripe SDK instance
 * @param {object} options.ctx - Assistant instance
 * @returns {object|null}
 */
async function resolveMatchFromCharge({ charge, stripe, ctx }) {
  if (!charge || charge.status !== 'succeeded') {
    ctx.log(`Charge ${charge?.id} status=${charge?.status}, skipping`);
    return null;
  }

  // Resolve UID + email from customer
  let uid = null;
  let email = null;
  const customerId = StripeLib.idOf(charge.customer);

  if (charge.customer && typeof charge.customer === 'object') {
    uid = charge.customer.metadata?.uid || null;
    email = charge.customer.email || null;
  } else if (customerId) {
    try {
      const customer = await stripe.customers.retrieve(customerId);
      uid = customer.metadata?.uid || null;
      email = customer.email || null;
    } catch (e) {
      ctx.error(`Failed to retrieve customer ${customerId}: ${redactTextForLog(e.message)}`);
    }
  }

  // The invoice this charge paid, and the subscription that invoice billed: none for a
  // one-time purchase
  const invoice = await StripeLib.invoiceOfCharge(charge, { ctx });
  const invoiceId = invoice?.id || null;
  const subscriptionId = StripeLib.subscriptionOfInvoice(invoice);

  ctx.log(`Matched charge=${charge.id}, customer=${customerId}, uid=${uid}, invoice=${invoiceId}, subscription=${subscriptionId}`);

  return {
    chargeId: charge.id,
    invoiceId: invoiceId,
    subscriptionId: subscriptionId,
    customerId: customerId,
    uid: uid,
    email: email,
  };
}
