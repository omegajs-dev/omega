/**
 * Disputes collection migration: names the person of each old dispute as `owner`, as
 * every document does. An old one names them inside its match, where no search finds them.
 *
 * No schema validation on purpose: the dispute pipeline owns the shape, and this
 * migration touches the person alone.
 */
const { runMigration, FieldValue } = require('../lib/migration-runner.js');

/**
 * Disputes collection migration handler.
 *
 * @param {Object} context - Handler context
 * @returns {Object} Migration results
 */
module.exports = async function ensurePaymentsDisputes(context) {
  return runMigration(context, {
    collection: 'payments-disputes',

    fixes: [
      // Fix: match.uid → owner, null for a dispute that matched nobody
      (data) => {
        const uid = data.match?.uid;
        const owner = data.owner || uid || null;

        if (uid === undefined && data.owner === owner) {
          return null;
        }

        return {
          ...(data.owner === owner ? {} : { owner }),
          ...(uid === undefined ? {} : { 'match.uid': FieldValue.delete() }),
        };
      },
    ],
  });
};
