import { redactTextForLog } from '../../../helpers/log-redaction.js';
import { getAuthUser } from '../../../libraries/auth-user.js';
import { updateExisting } from '../../../libraries/existing-doc.js';
import { takeJob } from '../../../libraries/take-job.js';
import { DELETIONS, WAITING, updateDeletion, endDeletion } from '../../../libraries/person/deletion-job.js';
import { erasePerson, describeLeft } from '../../../libraries/person/erase.js';
import { sayGoodbye } from '../../../libraries/person/goodbye.js';

/**
 * Firestore trigger: users-deletions/{uid} onWrite, the deletion of what a gone account left.
 *
 * It starts on `pending`, says the goodbye where nobody has, and takes the person out of every
 * collection, their files and their sessions (libraries/person/erase.js). A run that leaves
 * something is `failed`, naming it, and the sweep (events/cron/frequent/sweep-jobs.js) starts it
 * again: a run asks everything anew, so it does the rest. A run that leaves nothing waits for the
 * second look, and the second one takes the job away.
 */
export default async ({ ctx, omega, change, context }) => {
  // Short-circuit: a job that is removed, still held, waits or runs
  if (change.after.data()?.status !== 'pending') {
    return;
  }

  const { uid } = context.params;
  const { admin } = omega.firebase;
  const job = await takeJob(admin, admin.firestore().doc(`${DELETIONS}/${uid}`));

  if (!job) {
    ctx.log(`Deletion of ${uid}: another run has it`);
    return;
  }

  let error;

  try {
    if (await getAuthUser(admin, uid)) {
      await endDeletion({ admin, uid });
      ctx.warn(`Deletion of ${uid} stopped: the account still exists`);
      return;
    }

    if (!job.goodbye) {
      await sayGoodbye({ ctx, omega, uid, context });
      await updateDeletion({ admin, uid }, { goodbye: true });
    }

    // An open page can make the record anew. It names no `owner` then, so no search would find it
    await updateExisting(admin.firestore().doc(`users/${uid}`), { owner: uid });

    const { left } = await erasePerson({ ctx, omega, uid });

    error = describeLeft(left);
  } catch (e) {
    error = redactTextForLog(`${e}`);
    ctx.error(`Deletion of ${uid} failed:`, redactTextForLog(e));
  }

  if (error) {
    await updateDeletion({ admin, uid }, { status: 'failed', error, retryCount: job.retryCount + 1 });
    return;
  }

  // Something can be stored behind the first look: by a function that still ran, a brand's own job
  // above all, or by an open page, whose sign-in counts in the database rules for up to an hour.
  // The sweep starts the second look once both have ended, so a third finds nothing
  if (!job.looked) {
    await updateDeletion({ admin, uid }, { status: WAITING, looked: true, error: null });
    ctx.log(`Deletion of ${uid}: a second look comes in a little over an hour`);
    return;
  }

  await endDeletion({ admin, uid });
};
