/**
 * The cancel-flow save offer (docs/backend/payment-system.md § POST /payments/winback).
 *
 * The offer's numbers are the brand's (`payment.winback` in omega.json5), so none
 * live here. It is handed on as a discount-codes validate() result, the one shape
 * the coupon builder, the order doc and the analytics line read. It is not a code
 * anyone can type: what a customer may enter is the codes table alone.
 */
const { resolveWinbackOffer } = require('@omega.js/config');
const { brandCurrency, decimalOf } = require('./money.js');

/**
 * The offer a resolved config makes, framework default applied.
 *
 * @param {object} config - The Omega instance's resolved config
 * @returns {{ enabled: boolean, percent?: number, unitAmount?: number, duration: string }}
 */
function resolveOffer(config) {
  return resolveWinbackOffer(config?.payment);
}

/**
 * The offer as a discount-codes validate() result.
 *
 * The code carries the number, `WINBACK10OFF` for ten dollars, because the coupon id is
 * built from it: a brand that changes its offer gets a new coupon.
 * The absent shape is OMITTED, never set to undefined: this object is written onto
 * payments-orders/{orderId}, and firebase-admin refuses an undefined value.
 *
 * @param {object} offer - A resolveOffer() result
 * @param {object} config - The Omega instance's resolved config, for its currency
 * @returns {{ valid: boolean, code: string, percent?: number, unitAmount?: number, duration: string }}
 */
function toDiscount(offer, config) {
  const { unitAmount, percent, duration } = offer;
  const isFlat = unitAmount > 0;

  return {
    valid: true,
    code: isFlat ? `WINBACK${decimalOf({ unitAmount, currency: brandCurrency(config) })}OFF` : `WINBACK${percent}`,
    ...(isFlat ? { unitAmount } : { percent }),
    duration: duration,
  };
}

module.exports = { resolveOffer, toDiscount };
