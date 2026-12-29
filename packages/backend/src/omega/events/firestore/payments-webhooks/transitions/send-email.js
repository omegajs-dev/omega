/**
 * Shared email helper of every order mail: the payment transition handlers' and the
 * abandoned cart cron's
 * Sends transactional order emails directly via the shared email library (no HTTP round-trip)
 */
const moment = require('moment');
const { afterDiscount } = require('@omega.js/config/amounts');
const { promoShape } = require('../../../../libraries/payment/discount-codes.js');
const { moneyOf } = require('../../../../libraries/payment/money.js');

/**
 * Send an order email. Its caller waits for it: a function that ended may send nothing more.
 *
 * @param {object} options - Also the Context, `ctx`
 * @param {string} options.template - Email template name (card, plain, order, feedback)
 * @param {string} options.subject - Email subject line
 * @param {string[]} options.categories - SendGrid categories for filtering
 * @param {object} options.data - Template data (passed as-is to the email)
 * @param {object} options.userDoc - User document, passed as `to`
 * @returns {Promise<void>} Ends once the email is out; a user with no address is a logged skip
 * @throws {Error} When the send fails
 */
async function sendOrderEmail({ template, subject, categories, data, userDoc, ctx, copy, internalOnly, sender = 'orders' }) {
  const email = ctx.email;
  const uid = userDoc?.auth?.uid;

  if (!internalOnly && !userDoc?.auth?.email) {
    ctx.error(`sendOrderEmail(): No email found for uid=${uid}, skipping`);
    return;
  }

  const brandContact = ctx.omega.config?.brand?.contact;
  const to = internalOnly
    ? { email: brandContact?.email, name: brandContact?.name || ctx.omega.config?.brand?.name }
    : userDoc;

  const content = data?.content || {};
  ctx.log(`sendOrderEmail(): template=${template}, price=${moneyOf(content.unified?.payment) || 'none'}, frequency=${content.unified?.payment?.frequency}, totalToday=${content._computed?.totalToday}, firstCharge=${content._computed?.firstChargeAmount}, trial=${content.unified?.trial?.claimed}, productId=${content.unified?.product?.id}`);

  const result = await email.send({
    sender,
    to,
    subject,
    template,
    categories,
    copy: internalOnly ? false : copy !== false,
    // The brand has one of its own in its mailbox, and a copy here would name the person for good
    ...(internalOnly && { record: false }),
    data,
  });

  ctx.log(`sendOrderEmail(): Success template=${template}, uid=${uid}, status=${result.status}`);
}

/**
 * Format an ISO timestamp or Unix timestamp to display format
 *
 * @param {string|number} timestamp - ISO string or Unix timestamp (seconds)
 * @returns {string} Formatted date (e.g., 'Feb 25, 2026')
 */
function formatDate(timestamp) {
  if (!timestamp) {
    return '';
  }

  // Unix timestamp (number or numeric string)
  if (typeof timestamp === 'number' || /^\d+$/.test(timestamp)) {
    return moment.unix(Number(timestamp)).utc().format('MMM D, YYYY');
  }

  return moment(timestamp).utc().format('MMM D, YYYY');
}

/**
 * What a confirmation says of the money, as the texts its template prints: the first charge,
 * and the promo line of the order's code, which quotes the code's own terms and what it took
 * off. An old order's code can carry no shape: it gets no line, since a throw here is only
 * logged and would cost the customer their mail.
 *
 * @param {object} payment - The order's unified payment: the list price and its currency
 * @param {object|null} discount - The order's discount
 * @returns {{ firstCharge: string, promo: object }} `promo` spreads into the mail's `_computed`
 */
function receiptOf(payment, discount) {
  const listPrice = payment?.unitAmount || 0;
  const charged = afterDiscount(listPrice, discount);
  const shape = promoShape(discount);
  const text = (unitAmount) => moneyOf({ unitAmount, currency: payment?.currency });

  return {
    firstCharge: text(charged),
    promo: shape ? {
      promoCode: discount.code,
      ...(shape === 'percent' ? { promoPercent: discount.percent } : { promoAmount: text(discount.unitAmount) }),
      promoSavings: text(listPrice - charged),
    } : {},
  };
}

module.exports = {
  sendOrderEmail,
  formatDate,
  receiptOf,
};
