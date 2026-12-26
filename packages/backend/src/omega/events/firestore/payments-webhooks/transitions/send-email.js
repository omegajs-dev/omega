/**
 * Shared email helper of every order mail: the payment transition handlers' and the
 * abandoned cart cron's
 * Sends transactional order emails directly via the shared email library (no HTTP round-trip)
 */
const moment = require('moment');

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
  ctx.log(`sendOrderEmail(): template=${template}, price=${content.unified?.payment?.price}, frequency=${content.unified?.payment?.frequency}, totalToday=${content._computed?.totalToday}, firstCharge=${content._computed?.firstChargeAmount}, trial=${content.unified?.trial?.claimed}, productId=${content.unified?.product?.id}`);

  const result = await email.send({
    sender,
    to,
    subject,
    template,
    categories,
    copy: internalOnly ? false : copy !== false,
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

module.exports = {
  sendOrderEmail,
  formatDate,
};
