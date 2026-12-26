// The terms: the two boxes of the sign-up page and of /agree (one shared include,
// frontend/auth/consent.html), the ticks of a sign-up until the backend has them, and the
// pages a person may open before they agree.

// Libraries
import omega from '@omega.js/web/runtime';
import { pageOf } from '__main_assets__/js/libs/auth/routes.js';

// The terms have to be readable, an unsubscribe link has to work, and somebody with a paid
// plan can neither cancel nor delete behind them, so they can write to us
export const OPEN_BEFORE_TERMS = ['/agree', '/terms', '/privacy', '/cookies', '/contact', '/portal/email-preferences'];

// Where the tab keeps the ticks of its sign-up. Under an account they sit at `consent.<uid>`
// in the browser's storage, where the client's sender reads them (modules/activity.js)
const TAB_KEY = 'consent';

/**
 * Whether a page stays open to a person who has not agreed, a translated copy included.
 * @param {string} route - a path without the site's base path
 * @returns {boolean}
 */
export function isOpenBeforeTerms(route) {
  return OPEN_BEFORE_TERMS.includes(pageOf(route));
}

/** One box as the backend takes it: the decision, and the exact words beside it. */
function boxOf(id, ticked) {
  return {
    granted: ticked === true || ticked === 'on',
    text: document.querySelector(`label[for="${id}"]`)?.innerText.trim() || '',
  };
}

/**
 * The two boxes as the backend takes them.
 * @param {object} data - the form's data
 * @param {'signup'|'agree'} source - where they were ticked
 * @returns {{ source: string, legal: object, marketing: object }}
 */
export function readTicks(data, source) {
  return {
    source,
    legal: boxOf('consent-legal', data.consentLegal),
    marketing: boxOf('consent-marketing', data.consentMarketing),
  };
}

/**
 * Keep the ticks of a sign-up for this tab, before any Firebase call: there is no account
 * yet to put them under, and an OAuth sign-up leaves the page and comes back.
 * @param {object} data - the sign-up form's data
 */
export function keepTicks(data) {
  omega.storage.session.set(TAB_KEY, readTicks(data, 'signup'));
}

/**
 * Move the tab's ticks under the account that just appeared on the sign-up page. They are
 * that sign-up's alone, so on a shared computer they never count for somebody else.
 * @param {string} uid - the account
 */
export function claimTicks(uid) {
  const ticks = omega.storage.session.get(TAB_KEY, null);

  if (!ticks) {
    return;
  }

  omega.storage.set(`consent.${uid}`, ticks);
  omega.storage.session.remove(TAB_KEY);
}

/**
 * Check the legal box, a FormManager `validation` listener. Instead of highlighting it alone
 * in red (which frames it as "the one that matters"), BOTH boxes get the outline and one
 * message below: consent is a unit the person confirms, not a hurdle to clear.
 */
export function validateConsent({ data, setError }) {
  if (data?.consentLegal === true) {
    return;
  }

  // Phantom field name: it blocks the submit (FormManager checks errorCount > 0) and draws
  // nothing, since no field is called '__consent'. The outline and the message are below.
  setError('__consent', 'Agreement to Terms required');

  document.getElementById('consent-group')?.classList.add('is-invalid');

  // To a screen reader it is the one box that is wrong, and why
  const $legal = document.getElementById('consent-legal');
  $legal?.setAttribute('aria-invalid', 'true');
  $legal?.setAttribute('aria-describedby', 'consent-error');

  const $error = document.getElementById('consent-error');
  if ($error) {
    $error.textContent = `Please select "I agree" to the Terms of Service and Privacy Policy.`;
    $error.classList.remove('d-none');
  }
}

/** Take the consent error away once the person starts using the boxes. */
function clearConsentError() {
  document.getElementById('consent-group')?.classList.remove('is-invalid');
  document.getElementById('consent-error')?.classList.add('d-none');
  document.getElementById('consent-legal')?.removeAttribute('aria-invalid');
  document.getElementById('consent-legal')?.removeAttribute('aria-describedby');
}

/** Have validateConsent()'s error go with the next change of either box. */
export function clearConsentErrorOnChange() {
  ['consent-legal', 'consent-marketing'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', clearConsentError);
  });
}
