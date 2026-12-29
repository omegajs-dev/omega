import { JOBS } from '@omega.js/client/modules/background-job.js';
import { runJob } from '../../../libraries/background-job.js';
import { takeJob } from '../../../libraries/take-job.js';

/**
 * Firestore trigger: background-jobs/{id} onWrite, the work a route or a page has started.
 *
 * It starts on `pending` alone: each part a job writes calls it too. A job that is cut off
 * here stays `processing`, and the sweep (events/cron/frequent/sweep-jobs.js) starts it again.
 */
export default async ({ ctx, omega, change, context }) => {
  // Short-circuit: a job that is removed, runs or is over
  if (change.after.data()?.status !== 'pending') {
    return;
  }

  const { id } = context.params;
  const { admin } = omega.firebase;
  const ref = admin.firestore().doc(`${JOBS}/${id}`);
  const job = await takeJob(admin, ref);

  if (!job) {
    ctx.log(`Background job ${id}: another run has it`);
    return;
  }

  await runJob({ ctx, omega, ref, job });
};
