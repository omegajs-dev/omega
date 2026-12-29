// Deleting an account: the one form behind the account page's own section and the quiet link
// on /agree, whose person cannot open the account page. The backend deletes everything; this
// asks once more, sends the request and signs out.

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { PERSON_CHANGED } from '@omega.js/client/modules/request.js';
import omega from '@omega.js/web/runtime';
import { isSomebodyElse } from '__main_assets__/js/libs/auth/somebody-else.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';

const logger = createLogger('auth:delete');

const QUESTION = `Are you absolutely sure you want to delete your account?\n\nThis action CANNOT be undone.\n\nType "DELETE" to confirm:`;

/** Ask, then have the backend delete the account of whoever pressed. A refusal, theirs or its own, is thrown. */
async function deleteAccount(uid, reason) {
  // 1ms wait for the button to show its spinner before the dialog holds the page
  await new Promise((resolve) => setTimeout(resolve, 1));

  if (prompt(QUESTION) !== 'DELETE') {
    throw new Error('Account deletion cancelled. You must type "DELETE" exactly to confirm.');
  }

  const response = await omega.request('/omega/user', {
    method: 'DELETE',
    uid,
    // The farewell mail goes out before the answer, and its service gets a minute: a second
    // try would find the account gone
    timeout: 90000,
    tries: 2,
    body: {
      reason: reason || '',
      confirmed: true,
    },
  });

  logger.log('The backend answered:', response);

  if (!response.success) {
    throw new Error(response.message || 'Failed to delete account');
  }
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
    const { uid } = omega.auth.user;

    try {
      await deleteAccount(uid, data.reason);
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
