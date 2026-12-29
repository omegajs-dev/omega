/**
 * Flat owner fix: the old backend named a record's person as `owner: { uid }`,
 * and every current reader looks for the id itself.
 */

/**
 * Create the fix that makes `owner: { uid }` the id, `null` for nobody's. A record
 * whose owner is the id already is a strict no-op.
 *
 * @returns {Function} Fix function for runMigration: (data) => updates or null
 */
function createFlatOwnerFix() {
  return (data) => {
    if (typeof data.owner !== 'object' || data.owner?.uid === undefined) {
      return null;
    }

    return { owner: data.owner.uid };
  };
}

module.exports = { createFlatOwnerFix };
