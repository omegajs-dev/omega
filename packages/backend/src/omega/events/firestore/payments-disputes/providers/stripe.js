const moment = require('moment');

const { redactTextForLog } = require('../../../../helpers/log-redaction.js');
const { currencyOf, moneyOf } = require('../../../../libraries/payment/money.js');
const StripeLib = require('../../../../libraries/payment/providers/stripe.js');
const fetchFailure = require('../../../../libraries/payment/fetch-failure.js');
const isAlreadyGone = require('../../../../libraries/payment/provider-errors.js');
const { instanceEnv } = require('../../../../libraries/env.js');

/**
 * Stripe dispute provider: searchAndMatch(alert, ctx) finds the charge,
 * processDispute(match, alert, ctx) acts on it.
 *
 * Search charges, never invoices: a paid invoice can carry a null charge field (paid
 * from credit or balance), while a charge always carries the card's last4.
 */

/**
 * Find the Stripe charge matching this dispute alert: the one it names, or the only one
 * that fits. Its money goes back, so a guess would refund somebody else.
 *
 * If alert.chargeId is present (Chargeblast alert.updated), it is that charge or none. Else
 * search by amount, currency, card last4, ±2 day window, and the payment intent if there is one.
 *
 * @param {object} alert - Normalized alert data
 * @param {object} ctx - Assistant instance
 * @returns {object|null} Match details or null
 * @throws {Error} When more than one charge fits, or Stripe could not answer
 */
async function searchAndMatch(alert, ctx) {
  const stripe = StripeLib.init({ env: instanceEnv(ctx.omega) });

  // If Chargeblast already gave us the charge ID, it is never searched for: whatever a
  // search finds then is another charge. Stripe names some `py_`, such as a Link payment's
  if (/^(ch|py)_/.test(alert.chargeId)) {
    ctx.log(`Direct charge lookup: ${alert.chargeId}`);

    const charge = await readCharge(alert.chargeId, { stripe, ctx });

    return resolveMatchFromCharge({ charge, method: 'charge-id', stripe, ctx });
  }

  // Search charges by amount + currency + date range + card last4
  const alertDate = moment.utc(alert.transactionDate);

  if (!alertDate.isValid()) {
    throw new Error(`Invalid transactionDate: ${alert.transactionDate}`);
  }

  const start = alertDate.clone().subtract(2, 'days').unix();
  const end = alertDate.clone().add(2, 'days').unix();

  ctx.log(`Searching charges: amount=${moneyOf(alert)}, range=${moment.unix(start).format('YYYY-MM-DD')} to ${moment.unix(end).format('YYYY-MM-DD')}, last4=${alert.card.last4}`);

  const charges = await stripe.charges.search({
    limit: 100,
    query: `amount:${alert.unitAmount} AND currency:"${currencyOf(alert).toLowerCase()}" AND created>${start} AND created<${end} AND payment_method_details.card.last4:"${alert.card.last4}"`,
  });

  // The status is read off the answer, since the search filters by a cached one. The field
  // of the alert's payment intent is Chargeblast's free `metadata`, so it may hold any value
  const paymentIntentId = /^pi_/.test(alert.paymentIntentId) ? alert.paymentIntentId : null;
  const fitting = charges.data.filter((charge) => charge.status === 'succeeded'
    && charge.payment_method_details?.card?.last4 === alert.card.last4
    && (!paymentIntentId || StripeLib.idOf(charge.payment_intent) === paymentIntentId));

  ctx.log(`Found ${charges.data.length} charge(s), ${fitting.length} fit: last4=${alert.card.last4}, paymentIntentId=${paymentIntentId || 'none'}`);

  if (fitting.length > 1 || charges.has_more) {
    throw new Error(severalFit(fitting, { hasMore: charges.has_more }));
  }

  if (!fitting.length) {
    return null;
  }

  const charge = await readCharge(fitting[0].id, { stripe, ctx });

  return resolveMatchFromCharge({ charge, method: 'amount-and-card', stripe, ctx });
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

  // An alert in another currency than its charge, by its own word or by the brand's, has a
  // number that says nothing of the charge: what is left of that goes back whole
  const back = currencyOf(alert) === match.left.currency ? alert : match.left;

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
        amount: back.unitAmount,
      }, {
        idempotencyKey: `omega-dispute-refund-${match.chargeId}`,
      });

      result.refundId = refund.id;
      result.amountRefunded = back.unitAmount;
      result.currency = match.left.currency;
      result.refundStatus = 'success';

      ctx.log(`Refund success: refundId=${refund.id}, amount=${moneyOf(back)}, charge=${match.chargeId}`);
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
 * What the brand is told when the disputed charge is not certain: how many fit, and which
 * @returns {string}
 */
function severalFit(charges, { hasMore }) {
  const ids = charges.length ? ` (${charges.map((charge) => charge.id).join(', ')})` : '';
  const rest = hasMore ? ', and Stripe has more than one search shows' : '';

  return `No charge was refunded, since the disputed one is not certain: ${charges.length} fit${ids}${rest}`;
}

/**
 * Read a charge with the records that can name whose payment it is. A charge Stripe says
 * does not exist is no match; any other failure throws, so the dispute fails and the brand
 * is told to look.
 *
 * @param {string} chargeId - Stripe charge ID
 * @param {object} options.stripe - Stripe SDK instance
 * @param {object} options.ctx - Assistant instance
 * @returns {Promise<object|null>} The charge, or null when Stripe has none
 * @throws {Error} When Stripe could not answer
 */
async function readCharge(chargeId, { stripe, ctx }) {
  try {
    return await stripe.charges.retrieve(chargeId, {
      expand: ['customer', 'payment_intent'],
    });
  } catch (e) {
    if (!isAlreadyGone(e)) {
      throw fetchFailure(e, { provider: 'stripe', fn: 'readCharge', resourceType: 'charge', resourceId: chargeId });
    }

    ctx.log(`Stripe has no charge ${chargeId}: ${redactTextForLog(e.message)}`);
    return null;
  }
}

/**
 * Build a match object from a Stripe charge: its customer expanded, its invoice and
 * that invoice's subscription asked of Stripe by the charge's payment intent.
 *
 * @param {object|null} options.charge - Stripe charge as readCharge() answered it
 * @param {string} options.method - How the charge was found: 'charge-id' | 'amount-and-card'
 * @param {object} options.stripe - Stripe SDK instance
 * @param {object} options.ctx - Assistant instance
 * @returns {object|null}
 */
async function resolveMatchFromCharge({ charge, method, stripe, ctx }) {
  // readCharge() has said so already
  if (!charge) {
    return null;
  }

  if (charge.status !== 'succeeded') {
    ctx.log(`Charge ${charge.id} status=${charge.status}, skipping`);
    return null;
  }

  let customer = null;
  const customerId = StripeLib.idOf(charge.customer);

  if (charge.customer && typeof charge.customer === 'object') {
    customer = charge.customer;
  } else if (customerId) {
    try {
      customer = await stripe.customers.retrieve(customerId);
    } catch (e) {
      ctx.error(`Failed to retrieve customer ${customerId}: ${redactTextForLog(e.message)}`);
    }
  }

  // The invoice this charge paid, and the subscription that invoice billed: none for a
  // one-time purchase
  const invoice = await StripeLib.invoiceOfCharge(charge, { ctx });
  const invoiceId = invoice?.id || null;
  const subscriptionId = StripeLib.subscriptionOfInvoice(invoice);

  const uid = await StripeLib.ownerOfCharge(charge, { customer, invoice, ctx });

  ctx.log(`Matched charge=${charge.id}, customer=${customerId}, uid=${uid}, invoice=${invoiceId}, subscription=${subscriptionId}`);

  return {
    method: method,
    chargeId: charge.id,
    // What of the charge has not gone back yet, in the charge's own currency
    left: {
      unitAmount: charge.amount - (charge.amount_refunded || 0),
      currency: charge.currency.toUpperCase(),
    },
    invoiceId: invoiceId,
    subscriptionId: subscriptionId,
    customerId: customerId,
    uid: uid,
    email: customer?.email || null,
  };
}
