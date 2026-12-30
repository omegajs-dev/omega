// Deleting an account: the one form behind the account page's own section and the quiet link
// on /agree, whose person cannot open the account page. The backend deletes everything; this
// asks once more, sends the request and signs out.

// Libraries
import { errorWithCode } from '@omega.js/client/modules/error-with-code.js';
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { PERSON_CHANGED } from '@omega.js/client/modules/request.js';
import omega from '@omega.js/web/runtime';
import { requestDeletion } from '__main_assets__/js/libs/auth/request-deletion.js';
import { isSomebodyElse } from '__main_assets__/js/libs/auth/somebody-else.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';

const QUESTION = `Are you absolutely sure you want to delete your account?\n\nThis action CANNOT be undone.\n\nType "DELETE" to confirm:`;

// The backend's code for an account whose plan is still charged, and what a page that knows
// it already says instead of asking. The account page's notice holds the same sentence
const PLAN_RUNNING = 'plan-running';
const STILL_CHARGED = 'A payment service still charges for your plan, and deleting your account would not stop that. Cancel the plan first.';

/**
 * Whether a deletion was refused because a payment service charges for a plan.
 * @param {Error} error - what the form's submit threw: this page's own refusal, or the backend's
 * @returns {boolean}
 */
export function isPlanRunning(error) {
  return error.code === PLAN_RUNNING || error.properties?.additional?.code === PLAN_RUNNING;
}

/** Ask, then have the backend delete the account of whoever pressed. A refusal, theirs or its own, is thrown. */
async function deleteAccount({ uid, charged }, reason) {
  if (charged) {
    throw errorWithCode(STILL_CHARGED, PLAN_RUNNING);
  }

  // 1ms wait for the button to show its spinner before the dialog holds the page
  await new Promise((resolve) => setTimeout(resolve, 1));

  if (prompt(QUESTION) !== 'DELETE') {
    throw new Error('Account deletion cancelled. You must type "DELETE" exactly to confirm.');
  }

  await requestDeletion(uid, reason);
}

/**
 * Make a form the one that deletes the account of the person signed in.
 * @param {string} selector - the form; its field `reason`, if it has one, goes along
 * @param {object} [options]
 * @param {function(Error): void} [options.onRefused] - hears why nothing was deleted, beside the
 *   form's own notice, unless the page holds somebody else by then
 * @returns {FormManager} the form, for a page that holds it back
 */
export function setupDeleteForm(selector, { onRefused } = {}) {
  const formManager = new FormManager(omega, selector, {
    allowResubmit: false,
    warnOnUnsavedChanges: false,
    submittingText: 'Deleting account...',
    submittedText: 'Account Deleted!',
  });

  formManager.on('submit', async ({ data }) => {
    const { user } = omega.auth;
    const { uid } = user;

    try {
      await deleteAccount(user, data.reason);
    } catch (error) {
      // Not sent, since somebody else is on the way here: said at once, and not to them
      const isTheirs = error.code === PERSON_CHANGED ? omega.auth.user.uid === uid : !await isSomebodyElse(uid);

      if (isTheirs) {
        onRefused?.(error);
      }

      throw error;
    }

    // The session here is theirs now, and the notice would tell them that it ends
    if (await isSomebodyElse(uid)) {
      return;
    }

    formManager.showSuccess('Your account has been successfully deleted. You will now be signed out.');

    await omega.auth.signOut();

    setTimeout(() => {
      window.location.href = siteUrl('/');
    }, 1500);
  });

  return formManager;
}
