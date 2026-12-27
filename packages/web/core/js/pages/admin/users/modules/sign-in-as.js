/**
 * The "Sign in as user" dialog of the admin users page: a one-time link that signs whoever opens
 * it in as that user.
 */

import omega from '@omega.js/web/runtime';
import { newestOpening } from '__main_assets__/js/libs/newest-only.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';

const DIALOG = 'signin-as-modal';

const beginLink = newestOpening(DIALOG);

/**
 * Open the dialog and ask the backend for the user's link.
 * @param {string} uid
 * @param {string} email - what the dialog calls them
 */
export async function signInAsUser(uid, email) {
  const isOpen = beginLink();

  openSignInAsModalLoading(email);

  try {
    const response = await omega.request(`/omega/user/token`, {
      method: 'POST',
      timeout: 30000,
      tries: 1,
      log: true,
      body: { uid: uid },
    });

    const token = response?.token;
    if (!token) {
      throw new Error('No token returned from server');
    }

    const signinUrl = new URL(siteUrl('/signin'), window.location.origin);
    signinUrl.searchParams.set('authSignout', 'true');
    signinUrl.searchParams.set('authCustomToken', token);
    signinUrl.searchParams.set('returnUrl', '/dashboard/account');

    if (isOpen()) {
      showSignInAsModalReady(email, signinUrl.toString());
    }
  } catch (error) {
    console.error(`Failed to create sign-in link: uid=${uid}`, error);

    if (isOpen()) {
      showSignInAsModalError(error.message || 'Unknown error');
    }
  }
}

function openSignInAsModalLoading(email) {
  const $loading = document.getElementById('signin-as-loading');
  const $ready = document.getElementById('signin-as-ready');
  const $error = document.getElementById('signin-as-error');
  const $loadingEmail = document.getElementById('signin-as-loading-email');
  const $navigateBtn = document.getElementById('btn-signin-as-navigate');

  if ($loading) $loading.classList.remove('d-none');
  if ($ready) $ready.classList.add('d-none');
  if ($error) $error.classList.add('d-none');
  if ($navigateBtn) $navigateBtn.classList.add('d-none');
  if ($loadingEmail) $loadingEmail.textContent = email;

  const modal = bootstrap.Modal.getOrCreateInstance(document.getElementById(DIALOG));
  modal.show();
}

function showSignInAsModalReady(email, urlString) {
  const $loading = document.getElementById('signin-as-loading');
  const $ready = document.getElementById('signin-as-ready');
  const $error = document.getElementById('signin-as-error');
  const $email = document.getElementById('signin-as-email');
  const $url = document.getElementById('signin-as-url');
  const $copyBtn = document.getElementById('btn-signin-as-copy');
  const $navigateBtn = document.getElementById('btn-signin-as-navigate');

  if ($loading) $loading.classList.add('d-none');
  if ($error) $error.classList.add('d-none');
  if ($ready) $ready.classList.remove('d-none');
  if ($navigateBtn) $navigateBtn.classList.remove('d-none');
  if ($email) $email.textContent = email;
  if ($url) $url.value = urlString;

  if ($copyBtn) {
    $copyBtn.onclick = async () => {
      await navigator.clipboard.writeText(urlString).catch(() => {});
      const originalHTML = $copyBtn.innerHTML;
      $copyBtn.innerHTML = `<i class="fa-solid fa-circle-check fa-sm"></i>`;
      $copyBtn.classList.add('btn-success');
      $copyBtn.classList.remove('btn-outline-adaptive');
      setTimeout(() => {
        $copyBtn.innerHTML = originalHTML;
        $copyBtn.classList.remove('btn-success');
        $copyBtn.classList.add('btn-outline-adaptive');
      }, 1500);
    };
  }

  if ($navigateBtn) {
    $navigateBtn.onclick = () => {
      window.open(urlString, '_blank', 'noopener');
    };
  }
}

function showSignInAsModalError(message) {
  const $loading = document.getElementById('signin-as-loading');
  const $ready = document.getElementById('signin-as-ready');
  const $error = document.getElementById('signin-as-error');
  const $errorMessage = document.getElementById('signin-as-error-message');
  const $navigateBtn = document.getElementById('btn-signin-as-navigate');

  if ($loading) $loading.classList.add('d-none');
  if ($ready) $ready.classList.add('d-none');
  if ($error) $error.classList.remove('d-none');
  if ($navigateBtn) $navigateBtn.classList.add('d-none');
  if ($errorMessage) $errorMessage.textContent = message;
}
