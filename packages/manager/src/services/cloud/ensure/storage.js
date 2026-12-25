/**
 * Ensure the Firebase Storage default bucket exists and is linked
 * (new buckets: {projectId}.firebasestorage.app; pre-Oct-2024:
 * {projectId}.appspot.com).
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { alreadyThere, needsBlaze } = require('../lib/refusals.js');

module.exports = async function ensureStorage(context) {
  const { firebaseApi: api, projectId } = context;

  // === READ ===
  const existing = await api.getStorageBucket(projectId);

  if (existing) {
    console.log(`      ${chalk.green('✓')} Storage bucket exists: ${chalk.cyan(existing.name)}`);
    return { state: { storage: { bucket: existing.name } } };
  }

  // === CHANGE ===
  const made = await change(context, {
    what: 'create the default storage bucket',
    write: () => api.createDefaultStorageBucket(projectId),
    known: (error) => alreadyThere(error) || needsBlaze(error),
    help: `Create it by hand: ${chalk.cyan(`https://console.firebase.google.com/project/${projectId}/storage`)}`,
  });
  if (!made) return;

  // One that was there already is one the read above missed: read back
  const bucket = made.answer ? made.answer.bucket : (await api.getStorageBucket(projectId))?.name;
  return { state: { storage: { bucket } } };
};
