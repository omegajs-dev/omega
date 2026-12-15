/**
 * Payment-provider rename migration: the stored `processor` field becomes
 * `provider` in the five collections TARGETS names. Nothing reads the old key,
 * so a document still holding it has no provider at all.
 *
 * A document with BOTH keys keeps `provider`, the newer one. A null value still
 * moves: `null` is what the schema stores for an account that never paid.
 *
 * No schema validation on purpose: the webhook pipeline owns these shapes, and
 * this migration touches ONE field.
 */
const { runMigration, FieldValue } = require('../lib/migration-runner.js');

// Every collection the payment pipeline stamps the provider onto, with the
// path the field sits at in that collection's documents.
const TARGETS = [
  { collection: 'users', legacy: 'subscription.payment.processor', current: 'subscription.payment.provider' },
  { collection: 'payments-orders', legacy: 'processor', current: 'provider' },
  { collection: 'payments-intents', legacy: 'processor', current: 'provider' },
  { collection: 'payments-webhooks', legacy: 'processor', current: 'provider' },
  { collection: 'payments-disputes', legacy: 'alert.processor', current: 'alert.provider' },
];

/**
 * Read a dot-notation path off a document, distinguishing "absent" from a
 * stored null.
 *
 * @param {Object} data - The document object
 * @param {string} path - Dot-notation field path
 * @returns {*} The value, or undefined when any segment is missing
 */
function readPath(data, path) {
  let target = data;

  for (const part of path.split('.')) {
    if (target === null || typeof target !== 'object' || !(part in target)) {
      return undefined;
    }
    target = target[part];
  }

  return target;
}

/**
 * Create the rename fix for one collection's field path.
 *
 * @param {string} legacy - The retired dot-notation path (`…processor`)
 * @param {string} current - The path it moves to (`…provider`)
 * @returns {Function} Fix function for runMigration: (data) => updates or null
 */
function createProviderRenameFix(legacy, current) {
  return (data) => {
    const legacyValue = readPath(data, legacy);
    if (legacyValue === undefined) {
      return null;
    }

    // Already renamed (by the current code, or by an earlier run) — the new
    // field is the newer of the two, so only the leftover goes.
    if (readPath(data, current) !== undefined) {
      return { [legacy]: FieldValue.delete() };
    }

    return {
      [current]: legacyValue,
      [legacy]: FieldValue.delete(),
    };
  };
}

/**
 * Payment-provider rename migration handler.
 *
 * @param {Object} context - Handler context
 * @returns {Object} Migration results, one stats block per collection
 */
module.exports = async function ensurePaymentProvider(context) {
  const output = {};
  let status;
  const warnings = [];

  for (const target of TARGETS) {
    const result = await runMigration(context, {
      collection: target.collection,
      fixes: [createProviderRenameFix(target.legacy, target.current)],
    });

    // Namespaced: three of these collections are ALSO migrated by another
    // handler in the same walk, and the service runner merges every
    // operation's output into one flat map — a bare `users` key would
    // silently overwrite the users migration's stats.
    for (const [collection, stats] of Object.entries(result.output || {})) {
      output[`payment-provider:${collection}`] = stats;
    }

    // A REST failure is credentials or permissions, which every remaining
    // collection would hit identically — stop and report rather than five
    // copies of the same error.
    if (result.status === 'error') {
      return { ...result, output };
    }

    if (result.status === 'warned') {
      status = 'warned';
      warnings.push(`${target.collection}: ${result.reason}`);
    }
  }

  return status ? { output, status, reason: warnings.join('; ') } : { output };
};

module.exports.TARGETS = TARGETS;
module.exports.createProviderRenameFix = createProviderRenameFix;
