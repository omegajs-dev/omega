/**
 * The claim on a job that a Firestore trigger runs: a document that waits as `pending`.
 * Google may hand over one event twice, and the sweep (events/cron/helpers/job-sweep.js)
 * may start a job again while its first event is still on the way.
 */
const { stamp } = require('@omega.js/client/modules/stamp.js');

/**
 * Take the job from `pending` to `processing`, so two events for one job run it once.
 *
 * @param {object} admin - The firebase-admin app
 * @param {object} ref - The job's document
 * @returns {Promise<object|null>} The job as it stood, null when another run took it or it is gone
 */
function takeJob(admin, ref) {
  return admin.firestore().runTransaction(async (transaction) => {
    const job = (await transaction.get(ref)).data();

    if (job?.status !== 'pending') {
      return null;
    }

    transaction.update(ref, { status: 'processing', 'metadata.updated': stamp() });

    return job;
  });
}

module.exports = { takeJob };
