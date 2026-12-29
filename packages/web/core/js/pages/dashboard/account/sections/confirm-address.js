/**
 * The "Email address" row among the sign-in methods: whether the account's address is
 * confirmed, and the button that mails its person the link that confirms it. The link is
 * Firebase's own and leads back to this page, whose next load says "Confirmed".
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';
import { isStillHere } from '__main_assets__/js/libs/auth/somebody-else.js';

const FORM = '#signin-method-address-form';
const STATUS = 'address-email';

export function init() {
  if (!document.querySelector(FORM)) {
    return;
  }

  const formManager = new FormManager(omega, FORM, {
    allowResubmit: false,
    warnOnUnsavedChanges: false,
    submittingText: 'Sending...',
    submittedText: 'Email Sent!',
  });

  formManager.on('submit', async () => {
    const { uid, email } = omega.auth.user;
    const { sent } = await omega.request('/omega/user/confirm-address', {
      method: 'POST',
      timeout: 60000,
    });

    // Somebody else can have come to the page since: the address is not theirs to see
    if (!await isStillHere(uid)) {
      return;
    }

    // Nothing to send: it was confirmed since this page loaded, on another device say. The
    // session here hears so too, and the row is drawn from it, now and at each later change
    if (!sent) {
      // Null when the session has just ended and the page has not heard so yet
      await (await omega.auth.sessionUser(uid))?.reload();
      await omega.auth.reload();

      // The button that had the focus is gone
      formManager.moveFocus(document.getElementById(STATUS));
      formManager.showSuccess(`${email} is already confirmed, so no link was sent.`);
      return;
    }

    formManager.showSuccess(`We sent a link to ${email}. Open it to confirm your address.`);
  });
}

export function loadData(account) {
  if (account.authenticated) {
    showAddress(account.email, account.profile.emailVerified);
  }
}

/** Say how the address stands. The button is there only while there is something to confirm. */
function showAddress(email, confirmed) {
  const $status = document.getElementById(STATUS);

  if ($status) {
    $status.textContent = confirmed ? 'Confirmed' : email ? `${email} (not confirmed)` : 'Not set';
  }

  document.querySelector(`${FORM} [data-action="confirm"]`)?.classList.toggle('d-none', confirmed || !email);
}
