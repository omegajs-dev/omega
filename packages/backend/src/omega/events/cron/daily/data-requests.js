import { stamp } from '@omega.js/client/modules/stamp.js';
import { updateExisting } from '../../../libraries/existing-doc.js';
import { dropCopy } from '../../../libraries/person/files.js';

// What the account page and the privacy page of every brand promise
const READY_AFTER_DAYS = 14;
const KEEP_DAYS = 30;

const DAY_SECONDS = 24 * 60 * 60;

/**
 * Data requests cron job: a request that has waited READY_AFTER_DAYS gets its copy from the
 * background job `data-copy`, which completes it. KEEP_DAYS after that its file is deleted and
 * it is `expired`. A request is met again each night until both are done, however old it is.
 */
export default async ({ ctx, omega }) => {
  const started = await eachDue({ ctx, omega, status: 'pending', since: 'created', days: READY_AFTER_DAYS }, async ({ own, doc }) => {
    await own.jobs.start('data-copy', { requestId: doc.id });
    own.log(`Data request ${doc.id}: its copy is being made`);
  });

  const expired = await eachDue({ ctx, omega, status: 'completed', since: 'completed', days: KEEP_DAYS }, async ({ own, doc }) => {
    await dropCopy({ omega, uid: own.uid, requestId: doc.id });
    await updateExisting(doc.ref, { status: 'expired', 'metadata.updated': stamp() });
    own.log(`Data request ${doc.id} is expired: its copy is deleted`);
  });

  ctx.log(`Completed! (${started} started, ${expired} expired)`);
};

/**
 * Do one thing for every request of a status that has had its days. One that fails stops no other.
 * @param {object} options
 * @param {object} options.ctx - The nightly job's own Context
 * @param {object} options.omega - The Omega instance
 * @param {string} options.status
 * @param {'created'|'completed'} options.since - The moment its days count from
 * @param {number} options.days
 * @param {function({ own: object, doc: object }): Promise<void>} work - `own` is the Context of its owner
 * @returns {Promise<number>} For how many it was done
 */
async function eachDue({ ctx, omega, status, since, days }, work) {
  const latest = stamp().timestampUNIX - (days * DAY_SECONDS);
  // One that names no such moment has had its days, so none stays as it is for good
  const isDue = (doc) => (doc.get(`metadata.${since}.timestampUNIX`) ?? 0) <= latest;
  let done = 0;

  await omega.utilities.iterateCollection(async ({ docs }) => {
    for (const doc of docs.filter(isDue)) {
      const own = ctx.forUser(doc.get('owner'));

      try {
        await work({ own, doc });
        done += 1;
      } catch (e) {
        own.error(`Data request ${doc.id} stays ${status} until the next night: ${e.message}`);
      }
    }
  }, { collection: 'data-requests', where: [{ field: 'status', operator: '==', value: status }] });

  return done;
}
