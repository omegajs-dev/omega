/**
 * Payment-provider rename migration: the stored `processor` field becomes
 * `provider` in the four payment collections TARGETS names. An account's own is
 * the `users` migration's, which converts that record whole.
 *
 * No schema validation on purpose: the webhook pipeline owns these shapes, and
 * this migration touches the provider's name alone.
 */
const { runMigrations } = require('../lib/migration-runner.js');
const { createProviderRenameFix } = require('../lib/provider-rename.js');

// Every collection the payment pipeline stamps the provider onto, with each
// path the name sits at in that collection's documents, old and new.
const TARGETS = [
  { collection: 'payments-orders', moves: [['processor', 'provider'], ['unified.payment.processor', 'unified.payment.provider']] },
  { collection: 'payments-intents', moves: [['processor', 'provider']] },
  { collection: 'payments-webhooks', moves: [['processor', 'provider']] },
  { collection: 'payments-disputes', moves: [['alert.processor', 'alert.provider']] },
];

/**
 * Payment-provider rename migration handler.
 *
 * @param {Object} context - Handler context
 * @returns {Object} Migration results, one stats block per collection
 */
module.exports = async function ensurePaymentProvider(context) {
  const migrations = TARGETS.map(({ collection, moves }) => ({
    collection,
    fixes: moves.map(([legacy, current]) => createProviderRenameFix(legacy, current)),
  }));

  // Three of these collections have a migration of their own in the same walk
  return runMigrations(context, migrations, { prefix: 'payment-provider:' });
};

module.exports.TARGETS = TARGETS;
