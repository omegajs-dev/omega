/**
 * The two answers of Google that are no failure and that several cloud steps share, each made
 * for the `known` of a change (lib/change.js). Both judge Google's own line: the client adds
 * the acting account and its remedies below it, which name accounts and policies of their own.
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

module.exports = { alreadyThere, needsBlaze };
