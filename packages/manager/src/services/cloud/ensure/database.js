/**
 * Ensure the Realtime Database default instance exists
 * ({projectId}-default-rtdb in us-central1).
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { alreadyThere, needsBlaze } = require('../lib/refusals.js');

module.exports = async function ensureDatabase(context) {
  const { firebaseApi: api, projectId } = context;

  // === READ ===
  let [database] = await api.listRealtimeDatabases(projectId);

  if (database) {
    console.log(`      ${chalk.green('✓')} Realtime Database exists`);
  } else {
    const made = await change(context, {
      what: 'create the Realtime Database',
      write: () => api.createRealtimeDatabase(projectId, 'us-central1'),
      known: (error) => alreadyThere(error) || needsBlaze(error),
    });
    if (!made) return;
    database = made.answer;
  }

  return {
    state: {
      database: {
        databaseURL: database?.databaseUrl || `https://${projectId}-default-rtdb.firebaseio.com`,
        ...(database?.name ? { name: database.name } : {}),
      },
    },
  };
};
