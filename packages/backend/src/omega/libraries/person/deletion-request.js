/**
 * A person's own request to have their account deleted. It stands on their record as `deletion`,
 * which the page follows live, and it waits: the night ends the account once its days are over
 * (events/cron/daily/waiting-deletions.js). docs/backend/personal-data.md
 */
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { cancelRequests } = require('./data-request.js');
const { DELETIONS, asksToEnd } = require('./deletion-job.js');
const { sendAskedEmail, sendHeldEmail } = require('./deletion-mails.js');

const recordRef = (omega, uid) => omega.firebase.admin.firestore().doc(`users/${uid}`);

/**
 * Begin the wait, cancel the person's open data requests in the same step, and mail them. A wait
 * that runs already goes on from its first moment, with no second mail. One that was held begins anew.
 * @param {object} options - `{ ctx, omega }`, the account's own, and
 * @param {string} options.uid - The account
 * @param {string} [options.reason] - Why, in the person's own words. It goes out with the mail, and their record does not hold it
 * @param {number} [options.asked] - The request the night found, as asksToEnd() takes it. The wait
 *   begins only while that one stands: a "Keep my account" that has landed since stays
 * @returns {Promise<boolean>} Whether a wait began
 */
async function askDeletion({ ctx, omega, uid, reason, asked }) {
  const ref = recordRef(omega, uid);

  const { cancelled, result: record } = await cancelRequests({ omega, uid }, async (transaction) => {
    const stored = (await transaction.get(ref)).data();

    // Gone with its account, kept meanwhile, or asked for before
    if (!stored || (asked && !asksToEnd(stored, asked)) || (asksToEnd(stored) && !stored.deletion.held)) {
      return null;
    }

    transaction.update(ref, { deletion: { asked: stamp(), held: null } });

    return stored;
  });

  if (!record) {
    return false;
  }

  // The reason is the person's own words, which can hold an address: a debug line alone
  ctx.log(`Account waits to be deleted: ${uid}, with ${cancelled.length} open data request(s) cancelled`);
  ctx.debug(`Account waits to be deleted: the reason of ${uid}:`, reason);

  await sendAskedEmail({ ctx, uid, record, cancelled, reason });

  return true;
}

/**
 * Leave an account waiting whose days are over, and say why. The first such night mails the person.
 * @param {object} options - `{ ctx, omega }`, the account's own, and
 * @param {string} options.uid - The account
 * @param {object} options.record - Its record
 * @param {number} options.asked - The request that is held, as asksToEnd() takes it
 * @param {string} options.message - The sentence that says what holds it (may-end.js)
 * @returns {Promise<boolean>} False when that request stands no more: nothing is held
 */
async function postponeDeletion({ ctx, omega, uid, record, asked, message }) {
  const ref = recordRef(omega, uid);

  const before = await omega.firebase.admin.firestore().runTransaction(async (transaction) => {
    const stored = (await transaction.get(ref)).data();

    // Kept meanwhile
    if (!asksToEnd(stored, asked)) {
      return null;
    }

    if (stored.deletion.held !== message) {
      transaction.update(ref, { 'deletion.held': message });
    }

    return stored.deletion;
  });

  if (!before) {
    return false;
  }

  ctx.log(`Account not deleted yet: ${uid} is held`);

  if (!before.held) {
    await sendHeldEmail({ ctx, uid, record, message });
  }

  return true;
}

/**
 * Take the request back.
 * @param {object} options
 * @param {object} options.omega - The Omega instance
 * @param {string} options.uid - The account
 * @returns {Promise<boolean>} False once the account is being deleted. True where nothing waited too
 */
async function keepAccount({ omega, uid }) {
  const firestore = omega.firebase.admin.firestore();
  const ref = recordRef(omega, uid);

  return firestore.runTransaction(async (transaction) => {
    const [record, job] = await transaction.getAll(ref, firestore.doc(`${DELETIONS}/${uid}`));

    if (job.exists) {
      return false;
    }

    if (asksToEnd(record.data())) {
      transaction.update(ref, { deletion: { asked: stamp(0), held: null } });
    }

    return true;
  });
}

module.exports = { askDeletion, postponeDeletion, keepAccount };
