/**
 * The answers of Google that are no failure and that several cloud steps share: two for the
 * `known` of a change (lib/change.js), and those that pass by themselves, for the `waits` of a
 * wait (lib/write-when-ready.js). Each judges Google's own line: the client adds the acting
 * account and its remedies below it, which name accounts and policies of their own.
 */
const { firstLine } = require('../../../lib/change.js');
const { reasonOf } = require('../../../lib/google-auth.js');

// The word as Google writes it (`Billing must be enabled`, `BILLING_NOT_ENABLED`), never as a part
// of an account's address, a project's id, a link, a permission or the Billing API's name
const BILLING = /(?<![\w@./-])billing(?![a-z@-]|\.\w| api)|\bblaze\b/i;

/**
 * Whether Google refused a create because the thing exists.
 *
 * @param {Error} error
 * @returns {true|undefined}
 */
function alreadyThere(error) {
  const exists = error.status === 'ALREADY_EXISTS'
    || error.status === 409
    || /already (exists|been enabled)|ALREADY_EXISTS/i.test(firstLine(error));

  return exists || undefined;
}

/**
 * Whether Google refused a part of the project for want of the paid plan. Its own reason
 * decides (`BILLING_DISABLED`), and the words only when it gives none: a missing role or an
 * API that is off can speak of billing too.
 *
 * @param {Error} error
 * @returns {string|undefined} What must happen first
 */
function needsBlaze(error) {
  const reason = reasonOf(error);
  const forBilling = reason ? reason.includes('BILLING') : BILLING.test(firstLine(error));

  return forBilling ? 'the project is not on the paid Blaze plan (cloud.billingAccount)' : undefined;
}

/**
 * The account Google says it does not have, from its `Service account <email> does not exist`.
 *
 * @param {Error} error
 * @returns {string|undefined} Its email
 */
function missingAccount(error) {
  return firstLine(error).match(/([\w.-]+@[\w.-]+)\S* does not exist/)?.[1];
}

/**
 * Whether a call that names an account may pass by itself: Google has not made the account yet,
 * or does not show one just made. An API that is off is no such case: the client has waited for
 * one this run turned on (firebase-api.js), and any other stays off.
 *
 * @param {Error} error
 * @returns {boolean}
 */
function notReadyYet(error) {
  return Boolean(missingAccount(error)) || error.status === 'NOT_FOUND' || error.status === 404;
}

/**
 * Whether Google refused a policy because somebody wrote it after it was read, Google itself
 * included. It passes only where each try reads the policy again.
 *
 * @param {Error} error
 * @returns {boolean}
 */
function changedMeanwhile(error) {
  return error.httpStatus === 409;
}

module.exports = { alreadyThere, needsBlaze, missingAccount, notReadyYet, changedMeanwhile };
