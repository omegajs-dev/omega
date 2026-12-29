import { JOBS } from '@omega.js/client/modules/background-job.js';
import { stamp } from '@omega.js/client/modules/stamp.js';
import { KEEP_DAYS } from '../../../libraries/background-job.js';
import { FILE_HOURS, dropOldFiles } from '../../../libraries/job-files.js';

// How many one batch removes: Firestore's own limit
const BATCH_SIZE = 500;

/**
 * Background jobs cron job: a job holds a person's own words, so it goes KEEP_DAYS after it came
 * in, whatever became of it. A file a job has left in the storage goes after FILE_HOURS.
 */
export default async ({ ctx, omega }) => {
  const firestore = omega.firebase.admin.firestore();
  const old = firestore.collection(JOBS)
    .where('metadata.created.timestampUNIX', '<', stamp().timestampUNIX - (KEEP_DAYS * 24 * 60 * 60))
    .select()
    .limit(BATCH_SIZE);

  let removed = 0;

  // Each pass asks for what is left
  for (let page = await old.get(); !page.empty; page = await old.get()) {
    const batch = firestore.batch();

    page.docs.forEach(({ ref }) => batch.delete(ref));
    await batch.commit();
    removed += page.size;
  }

  ctx.log(`Removed ${removed} background job(s) older than ${KEEP_DAYS} days`);
  ctx.log(`Removed ${await dropOldFiles(omega)} file(s) of background jobs older than ${FILE_HOURS} hours`);
};
