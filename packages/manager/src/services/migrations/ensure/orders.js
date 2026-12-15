/**
 * Orders collection migration: folds the legacy `attribution.utm` blob of a
 * `payments-orders` doc into `attribution.first` and `attribution.last`. A doc
 * still holding the blob sends no campaign data on a server conversion.
 *
 * No schema validation on purpose: the payments webhook pipeline owns an order's
 * shape, and this migration touches attribution only.
 */
const { runMigration } = require('../lib/migration-runner.js');
const { createAttributionFoldFix } = require('../lib/attribution-touch.js');

/**
 * Orders collection migration handler.
 *
 * @param {Object} context - Handler context
 * @returns {Object} Migration results
 */
module.exports = async function ensureOrders(context) {
  return runMigration(context, {
    collection: 'payments-orders',

    fixes: [
      // Fix: legacy attribution blob → first/last touches
      createAttributionFoldFix(),
    ],
  });
};
