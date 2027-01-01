import { asksToEnd } from '../../../libraries/person/deletion-job.js';
import { askDeletion, postponeDeletion } from '../../../libraries/person/deletion-request.js';
import { endAccount } from '../../../libraries/person/end-account.js';
import { whatStandsInTheWay } from '../../../libraries/person/may-end.js';
import { REQUEST_WAIT_DAYS, eachDue } from '../helpers/each-due.js';

const ASKED = 'deletion.asked.timestampUNIX';

/**
 * Waiting deletions cron job: an account whose person asked for its deletion REQUEST_WAIT_DAYS ago
 * ends, after the same checks as when they asked. One that a check holds waits on, and is asked
 * about each night. Once nothing holds it, its wait begins anew. The oldest come first.
 *
 * The runner takes the jobs by name, so this one stands behind those that settle plans.
 */
export default async ({ ctx, omega }) => {
  let deleted = 0;
  let held = 0;
  let anew = 0;

  await eachDue({
    ctx,
    omega,
    collection: 'users',
    // A question about one field needs no index, and Firestore sorts by it
    where: [{ field: ASKED, operator: '>', value: 0 }],
    since: 'deletion.asked',
    days: REQUEST_WAIT_DAYS,
    personOf: (doc) => doc.id,
    says: (doc) => `The deletion of ${doc.id}`,
  }, async ({ own, doc }) => {
    const { id: uid } = doc;
    // The one request whose days are over. One made since has days of its own
    const asked = doc.get(ASKED);
    const record = (await doc.ref.get()).data();

    // Kept since the list was read, asked for anew, or gone
    if (!asksToEnd(record, asked)) {
      return;
    }

    const account = { ctx: own, omega, uid, record, asked };
    const obstacle = await whatStandsInTheWay({ ...account, isOwn: true });

    if (obstacle) {
      if (await postponeDeletion({ ...account, message: obstacle.message })) held += 1;
    } else if (record.deletion.held) {
      if (await askDeletion(account)) anew += 1;
    } else if (await endAccount(account)) {
      deleted += 1;
    }
  });

  ctx.log(`Completed! (${deleted} deleted, ${held} held, ${anew} waiting anew)`);
};
