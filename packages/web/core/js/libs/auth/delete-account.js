// Deleting an account, and keeping it: the form behind the account page's own section and the
// quiet link on /agree, whose person cannot open the account page, and the button of the notice
// that stands on both while the account waits (_includes/frontend/auth/deletion-notice.html).
// The backend does both. Whether an account waits is on the person's record, which the page follows.

// Libraries
import { errorWithCode } from '@omega.js/client/modules/error-with-code.js';
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { PERSON_CHANGED } from '@omega.js/client/modules/request.js';
import omega from '@omega.js/web/runtime';
import { requestDeletion } from '__main_assets__/js/libs/auth/request-deletion.js';
import { isSomebodyElse } from '__main_assets__/js/libs/auth/somebody-else.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';

// What happens to an account whose sign-up is finished, and to one that never got that far
const WILL_WAIT = 'Your account will be deleted. This can take up to the longest time the law allows, and until it is done you can keep your account. A data request that is still open is cancelled now, and keeping your account does not bring it back.';
const GOES_AT_ONCE = 'Your account will be deleted at once. This cannot be undone.';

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

/**
 * What the question before a deletion says of a person's own account.
 * @param {object} user - the User of whoever asks
 * @returns {string} that it waits, or that it goes at once, as the backend decides it
 */
export function whatHappensTo({ flags }) {
  return flags.signupProcessed ? WILL_WAIT : GOES_AT_ONCE;
}

/**
 * Ask, then have the backend delete the account of whoever pressed. A refusal, theirs or its own, is thrown.
 * @returns {Promise<{ waiting: boolean|undefined }>} the backend's answer
 */
async function deleteAccount(user, reason) {
  if (user.charged) {
    throw errorWithCode(STILL_CHARGED, PLAN_RUNNING);
  }

  // 1ms wait for the button to show its spinner before the dialog holds the page
  await new Promise((resolve) => setTimeout(resolve, 1));

  if (prompt(`${whatHappensTo(user)}\n\nType "DELETE" to confirm:`) !== 'DELETE') {
    throw new Error('Account deletion cancelled. You must type "DELETE" exactly to confirm.');
  }

  return requestDeletion(user.uid, { reason, isFinished: user.flags.signupProcessed });
}

/**
 * Hand a refusal on to the page, unless it holds somebody else by then.
 * @param {Error} error
 * @param {string} uid - who pressed
 * @param {function(Error): void} [onRefused]
 * @returns {Promise<void>}
 */
async function tellRefusal(error, uid, onRefused) {
  // Not sent, since somebody else is on the way here: said at once, and not to them
  const isTheirs = error.code === PERSON_CHANGED ? omega.auth.user.uid === uid : !await isSomebodyElse(uid);

  if (isTheirs) {
    onRefused?.(error);
  }
}

/**
 * Put the focus on what takes a form's place, once the person's record says so. The backend's
 * answer can be here before it, and nothing on the page waits for either.
 * @param {FormManager} formManager
 * @param {object} change
 * @param {string} change.uid - whose record
 * @param {boolean} change.waits - whether their account waits to be deleted then
 * @param {HTMLElement|null} $element
 */
function moveFocusWithRecord(formManager, { uid, waits }, $element) {
  const stop = omega.auth.listen({ saved: false }, ({ user }) => {
    const isTheirs = user.uid === uid;

    if (isTheirs && (user.deletion.asked.timestampUNIX > 0) !== waits) {
      return;
    }

    stop();

    if (isTheirs) {
      formManager.moveFocus($element);
    }
  });
}

/**
 * Make a form the one that deletes the account of the person signed in. One that waits then stays
 * signed in, with the notice in the form's place; one that is gone at once leads home.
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
    let answer;

    try {
      answer = await deleteAccount(user, data.reason);
    } catch (error) {
      await tellRefusal(error, uid, onRefused);

      throw error;
    }

    // The session here is theirs now, and the notice would tell them that it ends
    if (await isSomebodyElse(uid)) {
      return;
    }

    if (answer.waiting) {
      formManager.showSuccess('Your account waits to be deleted.');
      moveFocusWithRecord(formManager, { uid, waits: true }, document.getElementById('deletion-notice-title'));
      // Open and empty behind the notice, for whoever keeps the account and asks again
      formManager.reset();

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

/**
 * Set up the button "Keep my account" of the notice.
 * @param {object} [options]
 * @param {HTMLElement|null} [options.$next] - what takes the focus once the notice is gone
 * @param {function(Error): void} [options.onRefused] - hears why the account is not kept, beside the
 *   form's own notice, unless the page holds somebody else by then
 * @returns {FormManager|null} the form, which waits for the server's account by itself. Null on a
 *   page of a brand's own that has no such notice
 */
export function setupKeepForm({ $next = null, onRefused } = {}) {
  const $form = document.getElementById('keep-account-form');

  if (!$form) {
    return null;
  }

  const formManager = new FormManager(omega, $form, {
    warnOnUnsavedChanges: false,
    submittingText: 'Keeping your account...',
  });

  // A saved account can show the notice before it is known who is here
  formManager.addGate('account');
  omega.auth.getUser().then(({ authenticated }) => {
    if (authenticated) {
      formManager.resolveGate('account');
    }
  });

  formManager.on('submit', async () => {
    const { uid } = omega.auth.user;

    try {
      await omega.request('/omega/user/deletion', {
        method: 'DELETE',
        uid,
        timeout: 30000,
        tries: 2,
      });
    } catch (error) {
      await tellRefusal(error, uid, onRefused);

      throw error;
    }

    // It is said of the account of whoever pressed
    if (await isSomebodyElse(uid)) {
      return;
    }

    formManager.showSuccess('Your account stays. If you still want a copy of your data, ask for it again.');
    moveFocusWithRecord(formManager, { uid, waits: false }, $next);
  });

  return formManager;
}
