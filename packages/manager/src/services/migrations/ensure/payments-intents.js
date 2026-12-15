/**
 * Payments-intents collection migration: folds the legacy `attribution.utm` blob
 * into `attribution.first` and `attribution.last`. The webhook reads an intent's
 * attribution back onto its order, so this is the upstream copy of what the
 * orders migration cures.
 *
 * No schema validation on purpose: the payments intent route owns the shape.
 */
const { runMigration } = require('../lib/migration-runner.js');
const { createAttributionFoldFix } = require('../lib/attribution-touch.js');

/**
 * Payments-intents collection migration handler.
 *
 * @param {Object} context - Handler context
 * @returns {Object} Migration results
 */
module.exports = async function ensurePaymentsIntents(context) {
  return runMigration(context, {
    collection: 'payments-intents',

    fixes: [
      // Fix: legacy attribution blob → first/last touches
      createAttributionFoldFix(),
    ],
  });
};
