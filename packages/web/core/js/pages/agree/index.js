// The /agree page: where the page guard (core/js/core/auth.js) sends a signed-in person who
// has not agreed to the terms, whatever page they were on. They agree and go back to it, or
// they leave: sign out, or delete the account. While it waits to be deleted a notice stands in
// the place of the terms (its markup's bindings), and "Keep my account" brings them back.

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { PERSON_CHANGED, WAKEUP_ROUTE } from '@omega.js/client/modules/request.js';
import omega from '@omega.js/web/runtime';
import { event } from '__main_assets__/js/libs/analytics.js';
import { isPlanRunning, setupDeleteForm, setupKeepForm } from '__main_assets__/js/libs/auth/delete-account.js';
import { followReturnUrl } from '__main_assets__/js/libs/auth/return-url.js';
import { isStillHere } from '__main_assets__/js/libs/auth/somebody-else.js';
import { clearConsentErrorOnChange, readTicks, validateConsent } from '__main_assets__/js/libs/auth/terms.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';

const logger = createLogger('agree');

// How long the buttons wait to hear who is signed in before the page says so and offers to
// load again. The person can still arrive after it: the wait goes on, and takes the words away
const ACCOUNT_TIMEOUT_MS = 15000;

// Module
export default async function () {
  // Warm the backend: the answer of this page is one request away. Fire-and-forget and
  // unauthenticated, since the backend answers a wakeup before it loads a route
  omega.request(WAKEUP_ROUTE, { wakeup: true });

  await omega.dom.ready();

  const $error = document.getElementById('agree-error');
  const $retry = document.getElementById('agree-retry');

  // Say what went wrong, or nothing, with the way on: `retry` loads the page again, `contact`
  // leads to us
  function say(message, { retry = false, contact = false } = {}) {
    $error.textContent = message;

    if (contact) {
      const $contact = document.createElement('a');
      $contact.className = 'alert-link';
      $contact.href = siteUrl('/contact');
      $contact.textContent = 'Contact us to cancel it.';
      $error.append(' ', $contact);
    }

    $error.classList.toggle('d-none', !message);
    $retry.classList.toggle('d-none', !retry);
  }

  const agreeForm = new FormManager(omega, '#auth-form', {
    allowResubmit: false,
    warnOnUnsavedChanges: false,
    submittingText: 'Saving...',
    submittedText: 'Thank you!',
  });
  const deleteForm = setupDeleteForm('#agree-delete-form', {
    // The billing page, where a plan is cancelled, lies behind the terms: we do it for them
    onRefused: (error) => say(error.message, { contact: isPlanRunning(error) }),
  });
  const keepForm = setupKeepForm({
    $next: document.getElementById('consent-legal'),
    onRefused: (error) => say(error.message),
  });

  agreeForm.on('validation', validateConsent);
  agreeForm.on('submit', async ({ data }) => {
    say('');

    const { uid } = omega.auth.user;

    try {
      const { agreed } = await omega.auth.sendActivity({ consent: readTicks(data, 'agree') });

      if (!agreed) {
        throw new Error('Your answer was not saved. Please try again.');
      }
    } catch (error) {
      // Not sent, since somebody else is on the way here: said at once, and not to them
      const isTheirs = error.code === PERSON_CHANGED ? omega.auth.user.uid === uid : await isStillHere(uid);

      // The line stays on the page, where the form's own notice goes away
      if (isTheirs) {
        say(error.message);
      }

      throw error;
    }

    trackTerms('agree');

    if (await isStillHere(uid)) {
      followReturnUrl();
    }
  });

  // Runs once the form's own work is done: the account is deleted, or waits for it. The person
  // is still here then, so what an earlier press was refused for goes
  deleteForm.on('submit', () => {
    say('');
    trackTerms('delete');
  });
  keepForm?.on('submit', () => say(''));

  clearConsentErrorOnChange();

  // The boxes are emptied when somebody else signs in, a change no person made: the error on
  // them goes with it too
  agreeForm.$form.addEventListener('reset', () => {
    document.getElementById('consent-legal').dispatchEvent(new Event('change'));
  });

  $retry.addEventListener('click', () => window.location.reload());

  // Both forms act for the person signed in, so neither goes before the page knows them
  const forms = [agreeForm, deleteForm];
  forms.forEach((form) => form.addGate('account'));

  const deadline = setTimeout(() => {
    logger.warn(`Nobody is known to be signed in after ${ACCOUNT_TIMEOUT_MS}ms, offering to load again`);
    say('We could not check your sign-in. Check your connection and try again.', { retry: true });
  }, ACCOUNT_TIMEOUT_MS);

  omega.auth.getUser().then(({ authenticated }) => {
    clearTimeout(deadline);

    // The page guard leads a signed-out visitor to sign in
    if (authenticated) {
      forms.forEach((form) => form.resolveGate('account'));
    }
  });

  omega.auth.listen({ saved: false }, ({ user }, last) => {
    // The same person, a changed account say
    if (last?.user.uid === user.uid) {
      return;
    }

    if (user.authenticated) {
      // Whatever stands there was said to the last one, or of a sign-in that is here now
      say('');
      sendOnWhoAgreed(user);
    } else if (last && deleteForm.state !== 'submitting') {
      // Signed out here or in another tab. A deletion ends the session too, and counts itself
      trackTerms('sign_out');
    }
  });
}

// What a person did here, once it is done
function trackTerms(action) {
  event('user_terms_action', {
    action: action,
  });
}

// Somebody who has agreed already has nothing to do here. When the backend does not answer,
// the page stays as it is, and its form asks again
async function sendOnWhoAgreed({ uid }) {
  try {
    if (await omega.auth.settleTerms() && await isStillHere(uid)) {
      followReturnUrl();
    }
  } catch (error) {
    logger.warn('No answer about the terms:', error.message);
  }
}
