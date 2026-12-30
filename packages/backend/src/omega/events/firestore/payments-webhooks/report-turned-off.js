const { isCharged } = require('../../../helpers/account.js');
const { paymentProvider } = require('../../../libraries/payment/providers/index.js');
const { disabledAccountError } = require('../../../libraries/user-doc.js');

/**
 * Report a payment that came in for an account an admin has turned off: a plan that is charged
 * from now on, or a thing bought once. The payment is stored like every other and nothing is
 * cancelled or given back, so a person has to look at it.
 *
 * Ids alone: the report holds no address and no name (docs/shared/monitoring.md).
 *
 * @param {object} options - Also ctx, uid, provider and orderId
 * @param {object} options.userData - The account's record
 * @param {object} options.unified - What the event stored: the plan, or the thing bought once
 * @param {string} options.transitionName - The transition this run has claimed
 */
function reportTurnedOff({ ctx, uid, userData, provider, orderId, unified, transitionName }) {
  if (!disabledAccountError(userData)) {
    return;
  }

  const service = paymentProvider(provider).name;

  if (isCharged(unified)) {
    ctx.report(`An account that is turned off is charged (uid=${uid}): ${service} runs the plan ${unified.payment.resourceId} for it, order ${orderId}. End it with "Cancel plan" on the users page.`);
  } else if (transitionName === 'purchase-completed') {
    ctx.report(`An account that is turned off has paid (uid=${uid}): ${service}, order ${orderId}. Give the money back at ${service} itself, or turn the account on again.`);
  }
}

module.exports = { reportTurnedOff };
