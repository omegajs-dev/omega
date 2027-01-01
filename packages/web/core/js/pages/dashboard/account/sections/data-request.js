/**
 * Data Request Section JavaScript
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';
import { event } from '__main_assets__/js/libs/analytics.js';
import { isStillHere } from '__main_assets__/js/libs/auth/somebody-else.js';
import { saveFile } from '__main_assets__/js/libs/save-file.js';

let formManager = null;
let downloadFormManager = null;
let cancelFormManager = null;

// The backend sends its mail before it answers, and gives the mail service a minute
const ANSWER_TIMEOUT = 90000;

// Initialize data-request section
export async function init() {
  setupDataRequestForm();
  setupDownloadButton();
  setupCancelButton();
}

// Setup data request form
function setupDataRequestForm() {
  const $form = document.getElementById('data-request-form');
  if (!$form) {
    return;
  }

  formManager = new FormManager(omega, '#data-request-form', {
    allowResubmit: false,
    warnOnUnsavedChanges: false,
    submittingText: 'Submitting request...',
    submittedText: 'Request Submitted',
  });

  formManager.on('submit', async ({ data }) => {
    trackDataRequest('submit');

    const { uid } = omega.auth.user;
    const response = await omega.request(`/omega/user/data-request`, {
      method: 'POST',
      timeout: ANSWER_TIMEOUT,
      tries: 2,
      body: {
        confirmed: true,
        reason: data.reason || '',
      },
    });

    if (response.error) {
      throw new Error(response.message || 'Failed to submit data request. Please try again later.');
    }

    formManager.showSuccess(waitsText(response.request));

    // Somebody else can have come to the page since: the request is not theirs to see
    if (await isStillHere(uid)) {
      showRequestStatus(response.request);
      // The form that had the focus is gone
      formManager.moveFocus(document.getElementById('data-request-status-title'));
    }
  });
}

// Setup download form
function setupDownloadButton() {
  const $form = document.getElementById('data-request-download-form');

  if (!$form) {
    return;
  }

  downloadFormManager = new FormManager(omega, '#data-request-download-form', {
    allowResubmit: false,
    submittingText: 'Downloading...',
    submittedText: 'Downloaded!',
  });

  downloadFormManager.on('submit', async () => {
    const { uid } = omega.auth.user;
    const response = await omega.request(`/omega/user/data-request/download`, {
      method: 'GET',
      timeout: ANSWER_TIMEOUT,
    });

    if (response.error || !response.url) {
      throw new Error(response.message || 'Failed to download data.');
    }

    // Somebody else can have come to the page since: the data is not theirs to keep
    if (!await isStillHere(uid)) {
      return;
    }

    trackDataRequest('download');

    saveFile(response.url);
  });
}

// Setup cancel form
function setupCancelButton() {
  const $form = document.getElementById('data-request-cancel-form');

  if (!$form) {
    return;
  }

  cancelFormManager = new FormManager(omega, '#data-request-cancel-form', {
    allowResubmit: true,
    submittingText: 'Withdrawing...',
  });

  cancelFormManager.on('submit', async () => {
    const { uid } = omega.auth.user;
    const response = await omega.request(`/omega/user/data-request`, {
      method: 'DELETE',
      timeout: ANSWER_TIMEOUT,
    });

    if (response.error) {
      throw new Error(response.message || 'Failed to withdraw request.');
    }

    trackDataRequest('cancel');

    if (await isStillHere(uid)) {
      showRequestForm();
      // The button that had the focus is gone
      cancelFormManager.moveFocus(document.getElementById('data-request-form-trigger'));
    }
  });
}

// The status is asked for as the section opens (onShow). The section may be open, so also at once
// when somebody else has come to the page, and when a deletion is asked for, which cancels the request
export async function loadData(account, last) {
  if (!account.authenticated || !last) {
    return;
  }

  const { uid, deletion } = last.user;
  if (uid === account.uid && deletion.asked.timestampUNIX === account.deletion.asked.timestampUNIX) {
    return;
  }

  showRequestForm();
  await checkRequestStatus();
}

// Called when section is shown
export async function onShow() {
  await checkRequestStatus();
}

// Check request status from backend, once it is known who is there: it is their request
async function checkRequestStatus() {
  const { uid } = await omega.auth.getUser();
  let request = null;

  try {
    ({ request } = await omega.request(`/omega/user/data-request`, {
      method: 'GET',
      timeout: 30000,
    }));
  } catch (error) {
    // No active request or error: the form it is
  }

  // Somebody else has come to the page since: the answer is not theirs to see
  if (!await isStillHere(uid)) {
    return;
  }

  if (request) {
    showRequestStatus(request);
  } else {
    showRequestForm();
  }
}

// The day a request was sent
function dayOf({ metadata }) {
  return new Date(metadata.created.timestamp).toLocaleDateString();
}

// What a request that waits says, as it is sent and each time the section opens
function waitsText(request) {
  return `Your data request was submitted on ${dayOf(request)}. This can take up to the longest time the law allows. We mail you when your copy is ready.`;
}

// Show request status UI
function showRequestStatus(request) {
  const $status = document.getElementById('data-request-status');
  const $statusTitle = document.getElementById('data-request-status-title');
  const $statusMessage = document.getElementById('data-request-status-message');
  const $download = document.getElementById('data-request-download');
  const $cancel = document.getElementById('data-request-cancel');
  const $formContainer = document.getElementById('data-request-form-container');
  const $formTrigger = document.getElementById('data-request-form-trigger');

  if (!$status) {
    return;
  }

  if (request.status === 'expired') {
    showRequestForm();
    return;
  }

  $status.classList.remove('d-none');
  $formContainer.classList.add('d-none');
  if ($formTrigger) {
    $formTrigger.classList.add('d-none');
  }

  if (request.status === 'completed') {
    $statusTitle.textContent = 'Your data is ready';
    $statusMessage.textContent = `Your data request from ${dayOf(request)} has been processed. Click below to download your data package. This download will expire 30 days after your data became available.`;
    $download.classList.remove('d-none');
    if (downloadFormManager) {
      downloadFormManager.reset();
    }
    $cancel.classList.add('d-none');

    trackDataRequest('download_available');
  } else {
    $statusTitle.textContent = 'Request pending';
    $statusMessage.textContent = waitsText(request);
    $download.classList.add('d-none');
    $cancel.classList.remove('d-none');
    if (cancelFormManager) {
      cancelFormManager.reset();
    }
  }
}

// Show request form UI
function showRequestForm() {
  const $status = document.getElementById('data-request-status');
  const $formContainer = document.getElementById('data-request-form-container');
  const $formTrigger = document.getElementById('data-request-form-trigger');

  if (!$status || !$formContainer) {
    return;
  }

  $status.classList.add('d-none');
  $formContainer.classList.remove('d-none');
  if ($formTrigger) {
    $formTrigger.classList.remove('d-none');
  }

  // The request it sent is over, by a withdrawal or a deletion that was asked for: it takes a new one
  if (formManager?.state === 'submitted') {
    formManager.reset();
  }
}

// Tracking
function trackDataRequest(action) {
  event('user_data_request', {
    action: action,
  });
}
