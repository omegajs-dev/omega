/**
 * Feedback collection migration: names the person of each old answer as the id
 * itself, which is what the deletion of a person's data looks for.
 *
 * No schema validation on purpose: the feedback route owns the shape, and this
 * migration touches the owner alone.
 */
const { runMigration } = require('../lib/migration-runner.js');
const { createFlatOwnerFix } = require('../lib/flat-owner.js');

/**
 * Feedback collection migration handler.
 *
 * @param {Object} context - Handler context
 * @returns {Object} Migration results
 */
module.exports = async function ensureFeedback(context) {
  return runMigration(context, {
    collection: 'feedback',

    fixes: [
      // Fix: owner.uid (object) → owner (string)
      createFlatOwnerFix(),
    ],
  });
};
