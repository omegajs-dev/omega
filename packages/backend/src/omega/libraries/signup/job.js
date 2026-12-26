/**
 * The job of a sign-up's slow work, `users-signups/{uid}`, its one shape. It names the
 * account and nothing of the person. `omega_usersSignupOnWrite` starts on `pending` and
 * runs each part of libraries/signup/index.js that has no mark in `done`.
 */

/**
 * @param {string} uid - The account, and the job's own id
 * @param {{ updated: object, tag: string }} metadata - The stamp of the write that makes it
 * @param {object} [options]
 * @param {string[]} [options.done] - The parts it is not to run: each starts with its mark
 * @returns {object} The whole job, ready to write
 */
function signupJob(uid, { updated, tag }, { done = [] } = {}) {
  return {
    id: uid,
    owner: uid,
    status: 'pending',
    done: Object.fromEntries(done.map((id) => [id, true])),
    retryCount: 0,
    error: null,
    deadLetter: false,
    metadata: { created: updated, updated, tag },
  };
}

/**
 * The job of a finished account that says yes to the mails later: it joins the mailing
 * lists, and no other part of a sign-up runs. It takes signupJob()'s `uid` and `metadata`.
 *
 * @returns {object} The whole job, ready to write
 */
function listsJob(uid, metadata) {
  // Loaded here: the parts bring the mails with them, and this one job alone names them
  const { partsBut } = require('./index.js');

  return signupJob(uid, metadata, { done: partsBut('marketing') });
}

module.exports = { signupJob, listsJob };
