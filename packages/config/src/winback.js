/**
 * winback.js: the cancel-flow save offer, resolved once. The backend's apply route and
 * the web build both call this, so the dialog the customer reads and the coupon the
 * provider creates can never disagree about the number.
 *
 * The offer is percent-based OR amount-based, never both, and the absent shape is OMITTED
 * rather than set to undefined: a resolved offer is written into Firestore, and
 * firebase-admin refuses a document carrying an undefined value. A disabled offer still
 * RESOLVES its numbers, so a caller must read `enabled`.
 * The offer and its keys: docs/shared/config.md § The cancel-flow save offer.
 */

const { WINBACK_DURATIONS } = require('./schema.js');
const { schemaDefaults } = require('./defaults.js');
const { onUnlessOff } = require('./env-when.js');

const offerOn = onUnlessOff('payment.winback.enabled');

// What a brand that configures nothing gets, DERIVED from the schema's own
// `payment.winback` defaults. `duration: 'once'` is the next cycle only; 'forever' is
// the brand asking for a permanent price cut.
const WINBACK_OFFER_DEFAULTS = schemaDefaults().payment.winback;

/**
 * The save offer a `payment` section makes, with the framework default applied.
 *
 * @param {object|false} [payment] - The resolved config's `payment` section.
 * @returns {{ enabled: boolean, percent?: number, unitAmount?: number, duration: string }}
 */
function resolveWinbackOffer(payment) {
  const configured = (payment && payment.winback) || {};

  // A brand naming an amount is making an amount offer, and it carries no
  // percent at all — not even the default one, which would otherwise ride along
  // and give a provider two shapes to choose between.
  const shape = typeof configured.unitAmount === 'number'
    ? { unitAmount: configured.unitAmount }
    : { percent: typeof configured.percent === 'number' ? configured.percent : WINBACK_OFFER_DEFAULTS.percent };

  return {
    enabled: offerOn({ payment }),
    ...shape,
    duration: configured.duration || WINBACK_OFFER_DEFAULTS.duration,
  };
}

module.exports = { resolveWinbackOffer, WINBACK_OFFER_DEFAULTS, WINBACK_DURATIONS };
