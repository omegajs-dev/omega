/**
 * The slow work of a finished sign-up, part by part, as `omega_usersSignupOnWrite` runs
 * it (events/firestore/users-signups/on-write.js). A part is `{ id, run }`: `id` names its
 * mark in the job's `done`, and `run` takes `{ ctx, omega, uid, record, user, authUser,
 * context }`: `record` is the account's document as it stands when the part starts, `user`
 * the `User` built from it. A part that throws is run again.
 *
 * Every part is safe to repeat but the mails. `markFirst` marks a mail before it is sent,
 * so a run that dies in between costs one mail and never sends a second one.
 */
const { trackSignup } = require('../analytics/signup.js');
const { guessName } = require('./name.js');
const { creditReferrer } = require('./referral.js');
const { joinLists } = require('./marketing.js');
const { MAILS } = require('./mails.js');
const { runSignupHook } = require('./hook.js');

const PARTS = [
  { id: 'name', run: guessName },
  { id: 'referral', run: creditReferrer },
  { id: 'marketing', run: joinLists },
  { id: 'conversion', run: trackSignup },
  ...MAILS.map((mail) => ({ ...mail, markFirst: true })),
];

// The brand's own part, once every part above has its mark
const HOOK = { id: 'hook', run: runSignupHook };

/**
 * Every part's id but one, for a job that has only that one to run.
 * @param {string} id
 * @returns {string[]}
 */
function partsBut(id) {
  return [...PARTS, HOOK].map((part) => part.id).filter((each) => each !== id);
}

module.exports = { PARTS, HOOK, partsBut };
