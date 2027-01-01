import { stamp } from '@omega.js/client/modules/stamp.js';
import { updateExisting } from '../../../libraries/existing-doc.js';
import { dropCopy } from '../../../libraries/person/files.js';
import { REQUEST_WAIT_DAYS, eachDue } from '../helpers/each-due.js';

// What the account page and the privacy page of every brand promise
const KEEP_DAYS = 30;

/** The requests of one status, as eachDue() takes them. */
const requestsThatAre = (status) => ({
  collection: 'data-requests',
  where: [{ field: 'status', operator: '==', value: status }],
  personOf: (doc) => doc.get('owner'),
  says: (doc) => `Data request ${doc.id}`,
});

/**
 * Data requests cron job: a request that has waited REQUEST_WAIT_DAYS gets its copy from the
 * background job `data-copy`, which completes it. KEEP_DAYS after that its file is deleted and
 * it is `expired`. A request is met again each night until both are done, however old it is.
 */
export default async ({ ctx, omega }) => {
  const started = await eachDue({ ctx, omega, ...requestsThatAre('pending'), since: 'metadata.created', days: REQUEST_WAIT_DAYS }, async ({ own, doc }) => {
    await own.jobs.start('data-copy', { requestId: doc.id });
    own.log(`Data request ${doc.id}: its copy is being made`);
  });

  const expired = await eachDue({ ctx, omega, ...requestsThatAre('completed'), since: 'metadata.completed', days: KEEP_DAYS }, async ({ own, doc }) => {
    await dropCopy({ omega, uid: own.uid, requestId: doc.id });
    await updateExisting(doc.ref, { status: 'expired', 'metadata.updated': stamp() });
    own.log(`Data request ${doc.id} is expired: its copy is deleted`);
  });

  ctx.log(`Completed! (${started} started, ${expired} expired)`);
};
