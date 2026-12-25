/**
 * Ensure the Firestore database exists (nam5 US multi-region) with
 * Point-in-Time Recovery enabled (7-day disaster recovery).
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { alreadyThere, needsBlaze } = require('../lib/refusals.js');

const LOCATION = 'nam5';

module.exports = async function ensureFirestore(context) {
  const { firebaseApi: api, projectId, options = {} } = context;

  // === READ ===
  const existing = await api.getFirestoreDatabase(projectId);
  let made = null;

  if (existing) {
    console.log(`      ${chalk.green('✓')} Firestore database exists`);
  } else {
    made = await change(context, {
      what: `create the Firestore database (${LOCATION})`,
      write: () => api.createFirestoreDatabase(projectId, LOCATION),
      known: (error) => alreadyThere(error) || needsBlaze(error),
    });
    if (!made && !options.dryRun) return;
  }

  const pitrEnabled = await ensurePITR(context, existing);

  // A dry run made none, so there is no database to name
  if (!existing && !made) return;

  return {
    state: {
      firestore: {
        databaseId: '(default)',
        locationId: existing?.locationId || LOCATION,
        pitrEnabled,
      },
    },
  };
};

/**
 * Enable Point-in-Time Recovery on the database.
 *
 * @param {object} context - Handler context
 * @param {object|null} database - The database as it was read, null for a new one
 * @returns {Promise<boolean>} Whether it is on now
 */
async function ensurePITR(context, database) {
  const { firebaseApi: api, projectId } = context;

  if (database?.pointInTimeRecoveryEnablement === 'POINT_IN_TIME_RECOVERY_ENABLED') {
    console.log(`      ${chalk.green('✓')} PITR enabled (7-day recovery)`);
    return true;
  }

  const enabled = await change(context, {
    what: 'enable PITR (7-day recovery)',
    write: () => api.enableFirestorePITR(projectId),
    known: needsBlaze,
  });
  return Boolean(enabled);
}
