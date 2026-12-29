/**
 * Account faults: what is wrong with a converted account that its shape does not
 * show and no migration can settle, so the run names it for a person to look at.
 */
const { FREE_PLAN } = require('@omega.js/account/subscription');
const User = require('@omega.js/account/user');

/**
 * What a person has to settle on one account.
 *
 * @param {object} data - The account's record, after the fixes
 * @param {object} config
 * @param {object[]} [config.products] - The config's `payment.products`
 * @returns {{ field: string, message: string }[]} One per fault, as the schema check words its own
 */
function accountFaults(data, { products = [] }) {
  const { product, status, payment } = data.subscription ?? {};
  const isPaid = (product?.id || FREE_PLAN.id) !== FREE_PLAN.id;
  const faults = User.RESERVED_KEYS
    .filter((key) => Object.hasOwn(data, key))
    .map((field) => ({
      field,
      message: 'A User has a property of this name, so omega refuses the whole account. Rename your own field, in your code and in the records',
    }));

  // A person whose plan is over has the limits of the free one anyway
  if (isPaid && status !== 'cancelled' && !products.some(({ id }) => id === product.id)) {
    faults.push({
      field: 'subscription.product.id',
      message: `The config sells no product "${product.id}", so this person gets the limits of basic`,
    });
  }

  // A plan given by hand has no payment service either, and nothing to cancel there
  if (isPaid && !payment?.provider && (payment?.orderId || payment?.resourceId)) {
    faults.push({
      field: 'subscription.payment.provider',
      message: 'A paid plan names no payment service, so nobody can cancel, change or refund it',
    });
  }

  return faults;
}

module.exports = { accountFaults };
