/**
 * The end of an account: its sessions, the deletion's job, its sign-in and the mail, in that
 * order. Whoever calls it has asked may-end.js first. The job then takes what the person owns
 * (deletion-job.js). docs/backend/personal-data.md
 */
const fetch = require('wonderful-fetch');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { getAuthUser, hasAuthUser } = require('../auth-user.js');
const env = require('../env.js');
const { lookUp } = require('../look-up.js');
const { asksToEnd, holdDeletion, endDeletion } = require('./deletion-job.js');
const { sendDeletedEmail } = require('./deletion-mails.js');

/**
 * End an account now.
 * @param {object} options - `{ ctx, omega }`, the account's own, and
 * @param {string} options.uid - The account
 * @param {object|null} options.record - Its record. One that finished its sign-up gets the mail
 * @param {string} [options.reason] - Why, in the words of whoever deletes it
 * @param {number} [options.asked] - The person's request it ends on, as asksToEnd() takes it. It ends
 *   only while that one stands
 * @returns {Promise<boolean>} False when that request stands no more: nothing is deleted
 * @throws {Error} A 500 when the sign-in cannot be deleted. The account stays then
 */
async function endAccount({ ctx, omega, uid, record, reason, asked }) {
  const { admin } = omega.firebase;
  const authUser = await lookUp(() => getAuthUser(admin, uid));

  if (!authUser) {
    return alreadyDeleted({ ctx, admin, uid, asked });
  }

  // An account that was kept since keeps its sessions too. The job below asks once more
  if (asked && !asksToEnd((await omega.utilities.getRecord('users', uid))?.data(), asked)) {
    return false;
  }

  await endSessions({ ctx, omega, uid });

  // Stored first: Google's own event of the deleted account may never come, and then the sweep
  // starts the job (events/cron/frequent/sweep-jobs.js)
  if (!await holdDeletion({ ctx, admin, uid, made: authUser.metadata.creationTime, asked })) {
    return false;
  }

  try {
    await admin.auth().deleteUser(uid);
  } catch (e) {
    if (e.code === 'auth/user-not-found') {
      return alreadyDeleted({ ctx, admin, uid });
    }

    // Only while the account is there: else another request has deleted it, and the job is that one's
    if (await hasAuthUser(admin, uid).catch(() => false)) {
      await endDeletion({ admin, uid });
    }

    throw Object.assign(errorWithCode(`Failed to delete user: ${e}`, 500), { cause: e });
  }

  // The reason is a person's own words, which can hold an address: a debug line alone
  ctx.log(`Account deleted: ${uid}`);
  ctx.debug(`Account deleted: the reason of ${uid}:`, reason);

  // Waited for: a function that has answered may send nothing more. An account that never
  // finished its sign-up got no welcome mail, and gets none here
  if (record?.flags?.signupProcessed === true) {
    await sendDeletedEmail({ ctx, uid, record, reason });
  }

  return true;
}

/**
 * The end of an account that is gone from Firebase, as a page asks for one after a lost
 * connection, and no second mail. The first one's job stands and is left as it is. Where there
 * is none, a record without an account, it is stored here.
 */
async function alreadyDeleted({ ctx, admin, uid, asked }) {
  if (!await holdDeletion({ ctx, admin, uid, asked })) {
    return false;
  }

  ctx.log(`Account deleted: ${uid} was gone already`);

  return true;
}

/** Sign the person out everywhere. It never rejects: the sign-in goes all the same. */
async function endSessions({ ctx, omega, uid }) {
  ctx.log(`Signing out of all sessions for ${uid}...`);

  await fetch(`${omega.getApiUrl()}/omega/user/sessions`, {
    method: 'delete',
    timeout: 60000,
    response: 'json',
    tries: 2,
    // NO `log: true`: wonderful-fetch prints its whole configuration, headers
    // included, and this request's omega-admin-key header IS the live admin key.
    headers: {
      'omega-admin-key': env.get('OMEGA_ADMIN_KEY'),
    },
    body: {
      uid,
    },
  })
    .then((json) => {
      ctx.log(`Sign out of all sessions success`, json);
    })
    .catch((e) => {
      ctx.error(`Sign out of all sessions failed`, e);
    });
}

module.exports = { endAccount };
