import { JOBS } from '@omega.js/client/modules/background-job.js';
import { sweepJobs } from '../helpers/job-sweep.js';
import { failJob, refusalOf } from '../../../libraries/background-job.js';
import { DELETIONS, WAITING } from '../../../libraries/person/deletion-job.js';
import { SIGNUP_JOBS } from '../../../libraries/user-doc.js';

// The collections whose trigger runs a job once per write of `pending`, and what a log line says of each
const COLLECTIONS = [
  {
    // The webhook route answers the provider 200 as soon as the event is stored, so one the
    // trigger marked `failed` is never delivered again
    collection: 'payments-webhooks',
    describe: (data) => `provider=${data.provider}, event=${data.event?.type || 'unknown'}, owner=${data.owner || 'null'}, orderId=${data.orderId || 'null'}`,
  },
  {
    collection: SIGNUP_JOBS,
    describe: (data) => `owner=${data.owner}, done=${Object.keys(data.done || {}).join(',') || 'nothing'}`,
  },
  {
    // One that the end of an account stored and Google never told of waits here as `processing`
    collection: DELETIONS,
    describe: (data) => `owner=${data.owner}`,
    // Between its two looks. A sign-in token of the person ends an hour after it was made
    waiting: { status: WAITING, seconds: 65 * 60 },
  },
  {
    // A person waits in front of each. One that failed has told them so, and they can press again.
    // One that was cut off runs once more
    collection: JOBS,
    describe: (data) => `name=${data.name}, owner=${data.owner || 'null'}`,
    maxTries: 2,
    retryFailed: false,
    // Its last part would make the event that starts it again too big for Google to deliver
    reset: { progress: null },
    giveUp: failJob,
    refusalOf,
  },
];

/**
 * The sweep cron job: starts the stopped jobs of each collection again
 * (events/cron/helpers/job-sweep.js). A second pass is safe: a webhook's own guards make it
 * a no-op, a sign-up job runs only what it has no mark for, a deletion does what is left, and
 * a background job is told by its `retryCount` that it runs again.
 */
export default async ({ ctx, omega }) => {
  const admin = omega.firebase.admin;
  const swept = await Promise.allSettled(COLLECTIONS.map((jobs) => sweepJobs({ admin, ctx, ...jobs })));
  const failure = swept.find(({ status }) => status === 'rejected');

  // Each collection is swept whatever happened to the other
  if (failure) {
    throw failure.reason;
  }
};
