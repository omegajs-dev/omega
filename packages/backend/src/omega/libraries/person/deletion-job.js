/**
 * The job of a deleted account, `users-deletions/{uid}`, its one shape and its steps:
 *
 *   processing  whoever stored it still has work to do, or a run has it
 *   pending     starts `omega_usersDeletionOnWrite`
 *   waiting     the first look left nothing, and the sweep starts the second one
 *   failed      the sweep starts it again
 *
 * The sweep: events/cron/frequent/sweep-jobs.js. docs/backend/personal-data.md
 */
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { updateExisting } = require('../existing-doc.js');

const DELETIONS = 'users-deletions';

// The status between the two looks
const WAITING = 'waiting';

const refOf = (admin, uid) => admin.firestore().doc(`${DELETIONS}/${uid}`);

/**
 * @param {string} uid - The deleted account, and the job's own id
 * @returns {object} The whole job, ready to write. It holds nothing of the person but the id.
 *   `goodbye` is whether goodbye.js has run, `looked` whether a whole run has left nothing
 */
function deletionJob(uid) {
  const created = stamp();

  return {
    id: uid,
    owner: uid,
    status: 'processing',
    goodbye: false,
    looked: false,
    retryCount: 0,
    error: null,
    deadLetter: false,
    metadata: { created, updated: created },
  };
}

/**
 * Store the job, not started yet. One that stands already is the same deletion's and is left as
 * it is, unless the account was made after it, under an id used before. A record that does not
 * name the account as its `owner` gets it here: the deletion finds a person's documents by that
 * field alone, theirs included.
 * @param {object} options
 * @param {object} options.ctx - The Context to log through
 * @param {object} options.admin - The firebase-admin app
 * @param {string} options.uid - The account
 * @param {string} [options.made] - When Auth made it (`metadata.creationTime`)
 * @returns {Promise<object>} The job as it stands
 */
async function holdDeletion({ ctx, admin, uid, made }) {
  const recordRef = admin.firestore().doc(`users/${uid}`);

  const { job, fault } = await admin.firestore().runTransaction(async (transaction) => {
    const [record, standing] = (await transaction.getAll(recordRef, refOf(admin, uid))).map((doc) => doc.data());
    const isOlder = made && standing && standing.metadata.created.timestampUNIX * 1000 < Date.parse(made);
    const held = standing && !isOlder ? standing : deletionJob(uid);

    if (held !== standing) {
      transaction.set(refOf(admin, uid), held);
    }

    if (!record || record.owner === uid) {
      return { job: held, fault: null };
    }

    transaction.update(recordRef, { owner: uid });

    return { job: held, fault: record.owner ? 'names somebody else as its owner' : 'has no owner' };
  });

  if (fault) {
    ctx.report(new Error(`users/${uid} ${fault}, so no search would find it. It has one now. Others may lack it too: npx omega manage --migration=users --execute`));
  }

  return job;
}

/**
 * Change the job, as long as it is there: another run may have ended it.
 * @param {object} options
 * @param {object} options.admin - The firebase-admin app
 * @param {string} options.uid - The account
 * @param {object} update - The fields to change
 * @returns {Promise<void>}
 */
async function updateDeletion({ admin, uid }, update) {
  await updateExisting(refOf(admin, uid), { ...update, 'metadata.updated': stamp() });
}

/**
 * Start the job that holdDeletion() stored, on its first look.
 * @param {object} options
 * @param {object} options.admin - The firebase-admin app
 * @param {string} options.uid - The account
 * @param {boolean} [options.goodbye] - Whether the goodbye was said. Else the job says it
 * @returns {Promise<void>}
 */
async function startDeletion({ admin, uid, goodbye = false }) {
  await updateDeletion({ admin, uid }, { status: 'pending', looked: false, ...(goodbye && { goodbye }) });
}

/** Take the job away: it is done, or its account stays. */
async function endDeletion({ admin, uid }) {
  await refOf(admin, uid).delete();
}

module.exports = { DELETIONS, WAITING, holdDeletion, startDeletion, updateDeletion, endDeletion };
