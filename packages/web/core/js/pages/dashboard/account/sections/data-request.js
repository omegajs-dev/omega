/**
 * Data Request Section JavaScript
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';
import { event } from '__main_assets__/js/libs/analytics.js';
import { isStillHere } from '__main_assets__/js/libs/auth/somebody-else.js';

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

    formManager.showSuccess('Your data request has been submitted. Please check back in up to 14 business days.');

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
    const response = await omega.request(`/omega/user/data-request?action=download`, {
      method: 'GET',
      timeout: 60000,
    });

    if (response.error || !response.data) {
      throw new Error(response.message || 'Failed to download data.');
    }

    // Somebody else can have come to the page since: the data is not theirs to keep
    if (!await isStillHere(uid)) {
      return;
    }

    trackDataRequest('download');

    // Trigger file download
    const blob = new Blob([JSON.stringify(response.data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const $a = document.createElement('a');
    $a.href = url;
    $a.download = `my-data-${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild($a);
    $a.click();
    document.body.removeChild($a);
    URL.revokeObjectURL(url);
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

// The status is asked for as the section opens (onShow), and at once when somebody else has
// come to the page: the section may be open, and it shows the request of the person before
export async function loadData(account, last) {
  if (!account.authenticated || !last || last.user.uid === account.uid) {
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

  const createdDate = new Date(request.metadata.created.timestamp).toLocaleDateString();

  if (request.status === 'completed') {
    $statusTitle.textContent = 'Your data is ready';
    $statusMessage.textContent = `Your data request from ${createdDate} has been processed. Click below to download your data package. This download will expire 30 days after your data became available.`;
    $download.classList.remove('d-none');
    if (downloadFormManager) {
      downloadFormManager.reset();
    }
    $cancel.classList.add('d-none');

    trackDataRequest('download_available');
  } else {
    $statusTitle.textContent = 'Request pending';
    $statusMessage.textContent = `Your data request was submitted on ${createdDate}. Processing may take up to 14 business days. Please check back later.`;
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
}

// Tracking
function trackDataRequest(action) {
  event('user_data_request', {
    action: action,
  });
}
