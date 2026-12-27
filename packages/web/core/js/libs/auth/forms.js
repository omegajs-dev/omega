// Form wiring for the three auth pages: FormManager setup, shared validation,
// the provider-aware submit handler, and the signup consent UI.

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';
import { event } from '__main_assets__/js/libs/analytics.js';
import { markSignIn } from '__main_assets__/js/libs/auth/arrival.js';
import { handleEmailSignin, handleEmailSignup, handlePasswordReset } from '__main_assets__/js/libs/auth/email.js';
import { connectPendingProvider, signInWithProvider } from '__main_assets__/js/libs/auth/oauth.js';
import { clearOrphanMarkers } from '__main_assets__/js/libs/auth/orphan.js';
import { clearConsentErrorOnChange, keepTicks, validateConsent } from '__main_assets__/js/libs/auth/terms.js';

function stateChangeHandler(ctx, { state }) {
  // Hide initializing spinners and show hidden elements when state changes from initializing
  if (state !== 'initializing') {
    ctx.formManager.$form.querySelectorAll('.form-initializing-spinner').forEach(($el) => {
      $el.classList.add('d-none');
    });
  }
}

// Shared validation for signin/signup forms - only validate when email provider is selected
function validateEmailProvider({ data, setError, $submitButton }) {
  const provider = $submitButton?.getAttribute('data-provider');

  if (provider === 'email') {
    if (!data.email?.trim()) {
      setError('email', 'Email is required');
    }
    if (!data.password) {
      setError('password', 'Password is required');
    }
  }
}

// Whether a submit is the password the page asked for to connect a provider with
// (oauth.js askForPassword). It signs in to an account that exists, so it agrees to nothing.
function answersPending(ctx, $submitButton) {
  return Boolean(ctx.pending) && $submitButton?.getAttribute('data-provider') === 'email';
}

// Shared submit handler factory for signin/signup forms
function createAuthSubmitHandler(ctx, action, emailHandler) {
  return async ({ data, $submitButton }) => {
    const provider = $submitButton?.getAttribute('data-provider');

    // As the button is pressed: a provider leaves the page before anybody is signed in
    markSignIn();

    if (answersPending(ctx, $submitButton)) {
      await connectPendingProvider(ctx, data);
      return;
    }

    // Keep the ticks BEFORE any Firebase call: they must survive the redirect after it, and
    // the page after this one sends them. A deliberate signup also voids any orphan marker
    // this browser holds, since the backstop (orphan.js) deletes a marked account at
    // auth-ready, and somebody agreeing to the terms must never meet it.
    if (action === 'signup') {
      clearOrphanMarkers();
      keepTicks(data);
    }

    if (provider === 'email') {
      await emailHandler(ctx, data);
    } else if (provider) {
      await signInWithProvider(ctx, provider, action);
    }
  };
}

function buildFormManager(ctx, { submittingText, submittedText }) {
  const formManager = new FormManager(omega, '#auth-form', {
    autoReady: false, // The boot sequence calls ready() after checking redirect result
    allowResubmit: false,
    warnOnUnsavedChanges: false,
    submittingText,
    submittedText,
  });
  ctx.formManager = formManager;
  formManager.on('statechange', (event) => stateChangeHandler(ctx, event));
  return formManager;
}

export function initializeSigninForm(ctx) {
  const formManager = buildFormManager(ctx, {
    submittingText: 'Signing in...',
    submittedText: 'Signed In!',
  });

  formManager.on('validation', validateEmailProvider);
  formManager.on('submit', createAuthSubmitHandler(ctx, 'signin', handleEmailSignin));
}

export function initializeSignupForm(ctx) {
  const formManager = buildFormManager(ctx, {
    submittingText: 'Creating account...',
    submittedText: 'Account Created!',
  });

  formManager.on('validation', validateEmailProvider);
  formManager.on('validation', (submit) => {
    if (!answersPending(ctx, submit.$submitButton)) {
      validateConsent(submit);
    }
  });
  formManager.on('submit', createAuthSubmitHandler(ctx, 'signup', handleEmailSignup));

  clearConsentErrorOnChange();

  trackSignupStarted(formManager);
}

/**
 * The funnel ENTRY: without it only completed signups fire, and the drop-off
 * between reaching the form and finishing it is invisible.
 *
 * The honest entry is the first real ENGAGEMENT with the form — the first
 * keystroke in a field, or the press of a provider button — not the page view
 * (a bounce is not a started signup) and not every keystroke. One fire per page
 * view: the flag is what makes it one, since two listeners each carrying
 * `{ once: true }` would fire twice for a visitor who types and then clicks.
 *
 * @param {object} formManager - the signup form's FormManager
 */
function trackSignupStarted(formManager) {
  const $form = formManager.$form;

  if (!$form) {
    return;
  }

  let started = false;

  const start = (domEvent) => {
    if (started) {
      return;
    }

    started = true;

    // The provider button carries the method; typing in the form is the email one.
    const provider = domEvent?.target?.closest?.('[data-provider]')?.getAttribute('data-provider');

    event('sign_up_started', {
      method: provider || 'email',
    });
  };

  $form.addEventListener('input', start);
  $form.addEventListener('click', start);
}

export function initializeResetForm(ctx) {
  const formManager = buildFormManager(ctx, {
    submittingText: 'Sending...',
    submittedText: 'Email Sent!',
  });

  formManager.on('submit', ({ data }) => handlePasswordReset(ctx, data));
}
