/**
 * Provider rename fix: the old backend's name of a payment service, `processor`,
 * becomes `provider`. Nothing reads the old name, so a record that still holds it
 * names no payment service at all.
 */
const { getAtPath } = require('@omega.js/config');

const { FieldValue } = require('./migration-runner.js');

/**
 * Create the fix that moves one record's `processor` to its `provider`, and deletes
 * the old name in the same write.
 *
 * A name beats an empty `provider`: `null` is what the schema's defaults write, never
 * an answer. With a name in both the newer one stays.
 *
 * @param {string} legacy - The old dot-notation path (`…processor`)
 * @param {string} current - The path it moves to (`…provider`)
 * @returns {Function} Fix function for runMigration: (data) => updates or null
 */
function createProviderRenameFix(legacy, current) {
  return (data) => {
    // A stored null is a value and moves; only an absent field reads undefined
    const legacyValue = getAtPath(data, legacy);
    if (legacyValue === undefined) {
      return null;
    }

    const isNamed = (getAtPath(data, current) ?? null) !== null;

    return {
      ...(isNamed ? {} : { [current]: legacyValue }),
      [legacy]: FieldValue.delete(),
    };
  };
}

module.exports = { createProviderRenameFix };
