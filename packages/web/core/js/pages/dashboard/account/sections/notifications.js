/**
 * Notifications section — marketing email consent toggle.
 *
 * Reads consent.marketing.status from the user doc for the toggle's initial state.
 * User flips the toggle then clicks Save; on submit, POSTs to
 * /omega/marketing/email-preferences with subscribe|unsubscribe.
 * The server writes consent.marketing to the user doc + syncs SendGrid + Beehiiv.
 *
 * Uses FormManager for standard in-flight/success/error UX. On failure, the
 * error message is shown via FormManager and the toggle stays where the user
 * left it — they can try Save again without re-flipping.
 */
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';
import { createLogger } from '__main_assets__/js/libs/logger.js';

const logger = createLogger('account:push');

const FORM_ID = 'marketing-emails-form';
const TOGGLE_ID = 'marketing-emails';
const GRANT_DATE_ID = 'marketing-emails-grant-date';

let formManager = null;
let pushFormManager = null;

export function init() {
  const $form = document.getElementById(FORM_ID);
  if (!$form) {
    return;
  }

  formManager = new FormManager(omega, `#${FORM_ID}`, {
    autoReady: false,          // Wait for loadData() to populate the toggle
    allowResubmit: true,       // Save → flip again → Save again is normal flow
    warnOnUnsavedChanges: false, // Toggle changes are explicit-Save, not draft
  });

  formManager.on('submit', async ({ data }) => {
    const action = data.enabled ? 'subscribe' : 'unsubscribe';

    const response = await omega.request(`/omega/marketing/email-preferences`, {
      method: 'POST',
      timeout: 60000,
      tries: 2,
      body: { action },
    });

    if (!response?.success) {
      throw new Error(response?.message || 'Failed to update email preferences. Please try again.');
    }

    formManager.showSuccess(
      data.enabled
        ? 'Subscribed to email updates.'
        : 'Unsubscribed from email updates.'
    );
  });
}

// The first account, and each change of it: the grant date follows a Save by itself
export function loadData(account, last, config, saved) {
  if (!account.authenticated || !formManager) {
    return;
  }

  const $toggle = document.getElementById(TOGGLE_ID);
  if (!$toggle) {
    return;
  }

  const isGranted = account.consent?.marketing?.status === 'granted';

  // A toggle the person has flipped stays so until it is saved. FormManager empties the form
  // for the next one, so it is never somebody else's
  if (!formManager.isDirty()) {
    $toggle.checked = isGranted;
    formManager.setDirty(false);
  }

  // Show the original grant date if known: it tells the person what they agreed to, and when
  const grantTimestamp = account.consent?.marketing?.grantedAt?.timestamp;
  const isDated = Boolean(isGranted && grantTimestamp);
  const $date = document.getElementById(GRANT_DATE_ID);
  if ($date) {
    $date.textContent = isDated
      ? `Subscribed ${new Date(grantTimestamp).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}.`
      : '';
    $date.classList.toggle('d-none', !isDated);
  }

  // Never out of a save that is running
  if (formManager.state === 'initializing') {
    formManager.ready();
  }

  // The push state is this browser's, not the account's: once for each person, and it is tied to
  // them, so once the server has said who is there
  if (!saved && (last?.saved || last?.user.uid !== account.uid)) {
    initPushNotifications();
  }
}

function updatePushUI() {
  const $status = document.getElementById('push-notification-status');
  const $tokenInput = document.getElementById('push-token-value');

  if (!$status) {
    return;
  }

  const notifications = omega.notifications;
  const stored = omega.storage.get('notifications', {});
  const permission = typeof Notification !== 'undefined' ? Notification.permission : 'default';

  let state;
  if (stored.subscribed && stored.token) {
    state = 'subscribed';
    $status.innerHTML = '<span class="omega-status omega-status--ok"><span class="omega-dot omega-dot--ok"></span>Subscribed</span>';
    if ($tokenInput) { $tokenInput.value = stored.token; }
    if (pushFormManager) { pushFormManager._setDisabled(true); }
  } else if (!notifications.isSupported()) {
    state = 'not-supported';
    $status.innerHTML = '<span class="omega-status omega-status--warn"><span class="omega-dot omega-dot--warn"></span>Not supported</span>';
    if (pushFormManager) { pushFormManager._setDisabled(true); }
  } else if (permission === 'denied') {
    state = 'denied';
    $status.innerHTML = '<span class="omega-status omega-status--danger"><span class="omega-dot omega-dot--danger"></span>Denied</span>';
    if (pushFormManager) { pushFormManager._setDisabled(true); }
  } else {
    state = 'not-subscribed';
    $status.innerHTML = '<span class="omega-status"><span class="omega-dot omega-dot--muted"></span>Not subscribed</span>';
    if ($tokenInput) { $tokenInput.value = ''; }
    if (pushFormManager) { pushFormManager.ready(); }
  }

  logger.log('updatePushUI →', state, { storedSubscribed: stored.subscribed, storedToken: stored.token?.slice(-8), permission });
}

async function initPushNotifications() {
  const $status = document.getElementById('push-notification-status');
  const $form = document.getElementById('push-subscribe-form');

  if (!$status) {
    return;
  }

  const notifications = omega.notifications;

  // Full sync: validates permission + token + Firestore, then updates localStorage
  await notifications.syncSubscription();

  // Create the form once (always starts disabled), then let updatePushUI control its state
  if (notifications.isSupported() && $form && !pushFormManager) {
    $form.style.display = '';

    pushFormManager = new FormManager(omega, '#push-subscribe-form', {
      autoReady: false,
      allowResubmit: true,
    });

    pushFormManager.on('submit', async () => {
      logger.log('Subscribe button clicked');
      await notifications.subscribe();
      logger.log('Subscribe complete — updating UI');
      setTimeout(() => updatePushUI(), 0);
    });
  }

  // Now that the form exists, let updatePushUI set the correct state
  updatePushUI();
}
