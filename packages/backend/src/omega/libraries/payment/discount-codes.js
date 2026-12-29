/**
 * Discount codes: the SSOT for all promo codes. A code is EITHER percent-based or
 * amount-based, the two shapes Stripe's coupons come in:
 *   - percent: Percentage off (1-100), Stripe's `percent_off`
 *   - unitAmount: Flat amount off in the smallest unit of the brand's currency, Stripe's `amount_off`
 *   - duration: 'once' (first payment only)
 *   - eligible: Optional (user) => boolean, given a raw user doc or a User instance.
 *     If omitted, the code is valid for everyone.
 */
const { User } = require('../../helpers/account.js');
const { afterDiscount, moneyText } = require('@omega.js/config/amounts');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const registry = require('./providers/index.js');

// A User from a raw doc; a User passes through
const toUser = (user) => (user instanceof User ? user : new User(user));

const DISCOUNT_CODES = {
  // Website (displayed on pricing page, landing pages — no eligibility restrictions)
  'WELCOME15': { percent: 15, duration: 'once' },
  'SAVE10': { percent: 10, duration: 'once' },
  'FLASH20': { percent: 20, duration: 'once' },
  'GIFT15': { percent: 15, duration: 'once' },
  'WELCOME10OFF': { unitAmount: 1000, duration: 'once' },

  // Email campaigns (used by recurring sale seeds — restricted by audience)
  'UPGRADE15': {
    percent: 15,
    duration: 'once',
    eligible: (user) => {
      return toUser(user).plan === 'basic';
    },
  },
  'COMEBACK20': {
    percent: 20,
    duration: 'once',
    eligible: (user) => {
      return toUser(user).plan === 'basic' && user.subscription?.trial?.claimed === true;
    },
  },
  'MISSYOU25': {
    percent: 25,
    duration: 'once',
    eligible: (user) => {
      return toUser(user).everPaid && user.subscription?.status === 'cancelled';
    },
  },
  'TRYAGAIN10': {
    percent: 10,
    duration: 'once',
    eligible: (user) => {
      return user.subscription?.status === 'cancelled';
    },
  },
};

/**
 * Validate a discount code, optionally checking user eligibility.
 *
 * @param {string} code - The discount code (case-insensitive)
 * @param {object} [user] - User doc or User instance. If provided and the code has
 *   an eligible() function, eligibility is checked. If not provided, eligibility is skipped.
 * @returns {{ valid: boolean, code: string, percent?: number, unitAmount?: number, duration?: string, reason?: string }}
 */
function validate(code, user) {
  const normalized = (code || '').trim().toUpperCase();

  if (!normalized) {
    return { valid: false, code: normalized };
  }

  const entry = DISCOUNT_CODES[normalized];

  if (!entry) {
    return { valid: false, code: normalized };
  }

  // Check eligibility if user is provided and code has a restriction
  if (user && entry.eligible) {
    // A raw user doc or a User instance, alike
    if (!entry.eligible(user)) {
      return { valid: false, code: normalized, reason: 'not eligible' };
    }
  }

  // The result carries the ONE shape the code has; everything downstream reads this,
  // never the table. The absent shape is OMITTED, never undefined: the intent route
  // writes this object to Firestore, which refuses an undefined value, after the
  // provider has already created the real checkout session.
  return {
    valid: true,
    code: normalized,
    ...(entry.percent !== undefined && { percent: entry.percent }),
    ...(entry.unitAmount !== undefined && { unitAmount: entry.unitAmount }),
    duration: entry.duration,
  };
}

/**
 * Which shape a discount can be QUOTED as, or null for neither.
 *
 * A fresh valid result always has one. A discount read back off an old STORED order
 * is the case this exists for: it can be `valid` and carry no shape at all, and a
 * reader that assumed one would throw on it.
 *
 * @param {object} [discount] - A validate() result, a stored order's discount, or null
 * @returns {'percent'|'unitAmount'|null}
 */
function promoShape(discount) {
  if (discount?.valid !== true) {
    return null;
  }

  if (discount.percent > 0) {
    return 'percent';
  }

  return discount.unitAmount > 0 ? 'unitAmount' : null;
}

/**
 * The id of the coupon a provider keeps for a discount. It is deterministic, so the same
 * discount always finds the same coupon, and a flat one names its currency, the only one a
 * coupon works in. Never change its form: a brand's coupons would stop resolving.
 *
 * @param {object} discount - A validate() result (or the save offer as one)
 * @param {string} currency - What the brand sells in, in capital letters
 * @returns {string} `BEM_WELCOME15_15OFF_ONCE`, `BEM_WELCOME10OFF_1000USDOFF_ONCE`
 */
function couponIdOf(discount, currency) {
  const off = discount.unitAmount > 0 ? `${discount.unitAmount}${currency}` : discount.percent;

  return `BEM_${discount.code}_${off}OFF_${(discount.duration || 'once').toUpperCase()}`;
}

/**
 * What a code leaves of the FIRST charge, with a 400 refusal for a provider whose registry
 * row takes no $0 charge. A product priced 0 is not this case: each provider refuses it
 * with its own "No price configured".
 * @param {number} unitAmount - The charge before any code, in the currency's smallest unit
 * @param {object} [discount] - A validate() result, or null for no discount
 * @param {object} options
 * @param {string} options.provider - The provider id, a registry row
 * @param {string} options.currency - What the charge is in, for the refusal
 * @returns {number} The discounted charge, above zero unless the provider takes $0
 * @throws {Error} Coded 400 when the code leaves nothing the provider can charge
 */
function chargeableAmount(unitAmount, discount, { provider, currency }) {
  const capability = registry.paymentProvider(provider);

  if (!capability) {
    throw new Error(`No payment provider "${provider}" in the registry (libraries/payment/providers/index.js)`);
  }

  const charge = afterDiscount(unitAmount, discount);

  // A priced product that discounts to nothing can only have got there through a
  // code, since afterDiscount() returns the price untouched without one
  if (!capability.acceptsZeroCharge && unitAmount > 0 && charge <= 0) {
    throw errorWithCode(`Discount code ${discount.code} covers the full ${moneyText(unitAmount, currency)} price, so there is nothing for ${capability.name} to charge. Remove the code or choose another payment method.`, 400);
  }

  return charge;
}

module.exports = { validate, chargeableAmount, promoShape, couponIdOf, DISCOUNT_CODES };
