/**
 * A nightly job's walk over the documents whose days are over, and how many days a person's own
 * request waits. It lives outside the schedule's folder, whose every file the cron runner runs
 * as a job.
 */
const { stamp } = require('@omega.js/client/modules/stamp.js');

// How long a request for one's data, and one for the end of an account, waits before its job
// runs: there is time to look at it, and to take it back. No page, mail or answer names it
const REQUEST_WAIT_DAYS = 14;

const DAY_SECONDS = 24 * 60 * 60;

/**
 * Do one thing for every document that has had its days. One that fails stops no other.
 * @param {object} options - `{ ctx, omega }`, the nightly job's own, and
 * @param {string} options.collection
 * @param {Array<{ field: string, operator: string, value: * }>} options.where - Which of its documents wait
 * @param {string} options.since - The path of the stored date the days count from
 * @param {number} options.days
 * @param {function(object): string} options.personOf - The account a document is about
 * @param {function(object): string} options.says - The document's name in the log
 * @param {function({ own: object, doc: object }): Promise<void>} work - `own` is the Context of that account
 * @returns {Promise<number>} For how many it was done
 */
async function eachDue({ ctx, omega, collection, where, since, days, personOf, says }, work) {
  const latest = stamp().timestampUNIX - (days * DAY_SECONDS);
  // One that names no such moment has had its days, so none stays as it is for good
  const isDue = (doc) => (doc.get(`${since}.timestampUNIX`) ?? 0) <= latest;
  let done = 0;

  await omega.utilities.iterateCollection(async ({ docs }) => {
    for (const doc of docs.filter(isDue)) {
      const own = ctx.forUser(personOf(doc));

      try {
        await work({ own, doc });
        done += 1;
      } catch (e) {
        // With its cause: the error can hold the words for a person, and what a service answered lies behind them
        own.report(new Error(`${says(doc)} stays as it is until the next night`, { cause: e }));
      }
    }
  }, { collection, where });

  return done;
}

module.exports = { REQUEST_WAIT_DAYS, eachDue };
