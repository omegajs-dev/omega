import { sweepJobs } from '../helpers/job-sweep.js';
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
];

/**
 * The sweep cron job: starts the stopped jobs of each collection again
 * (events/cron/helpers/job-sweep.js). A second pass is safe: a webhook's own guards make it
 * a no-op, and a sign-up job runs only what it has no mark for.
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
