/**
 * Unit amount fix: a stored decimal amount of money becomes a whole number in the
 * smallest unit of its currency, under the new name `unitAmount`, with that currency
 * beside it. Nothing reads the old names.
 *
 * The name says which records are done, so a second run finds nothing. The `users`
 * migration runs it on an account, and `payment-amounts` on the payment collections.
 */
const { currencyDigits, getAtPath, toUnitAmount } = require('@omega.js/config');

const { FieldValue } = require('./migration-runner.js');

// What every price was charged in until a record named its currency
const OLD_RECORD_CURRENCY = 'USD';

/**
 * A stored decimal as a whole number, null for a stored null.
 *
 * @param {object} data - The record
 * @param {{ legacy: string, currency: string, isFloating?: boolean }} move
 * @returns {number|null}
 * @throws {Error} On a value that is no amount, naming its field
 */
function converted(data, { legacy, currency, isFloating }) {
  const decimal = getAtPath(data, legacy);
  const chargedIn = getAtPath(data, currency) ?? OLD_RECORD_CURRENCY;

  try {
    if (decimal === null) return null;

    const isRounded = isFloating && typeof decimal === 'number';
    return toUnitAmount(isRounded ? decimal.toFixed(currencyDigits(chargedIn)) : decimal, chargedIn);
  } catch (error) {
    throw new Error(`${legacy}: ${error.message}. No amount of this record was changed: correct it by hand and run this again`);
  }
}

/**
 * Create the fix that converts the amounts of one record, each field by itself.
 *
 * Of an old and a new name side by side the new one wins, since a payment event wrote it
 * later, unless it is empty and the old one is worth something: the defaults write a 0.
 * One value that is no amount leaves every amount of the record as it is.
 *
 * @param {Array<{ legacy: string, current: string, currency: string, isFloating?: boolean }>} moves -
 *   The path an amount had, the one it moves to, and where its currency stands. `isFloating` rounds
 *   a number to the currency's digits, for one stored as another service sent it
 * @returns {Function} Fix function for runMigration: (data) => updates or null
 */
function createUnitAmountFix(moves) {
  return (data) => {
    const updates = {};

    for (const move of moves) {
      const { legacy, current, currency } = move;
      const newer = getAtPath(data, current);
      let unitAmount = newer;

      // A stored null is a value and moves; only an absent field reads undefined
      if (getAtPath(data, legacy) !== undefined) {
        const older = converted(data, move);

        unitAmount = newer || older || (newer ?? older);
        updates[legacy] = FieldValue.delete();
        if (unitAmount !== newer) updates[current] = unitAmount;
      }

      if (unitAmount > 0 && !getAtPath(data, currency)) updates[currency] = OLD_RECORD_CURRENCY;
    }

    return Object.keys(updates).length > 0 ? updates : null;
  };
}

module.exports = { createUnitAmountFix };
