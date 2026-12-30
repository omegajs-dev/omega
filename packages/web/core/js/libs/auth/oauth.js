// OAuth provider flows: redirect-first sign-in (popup only for iframes and
// the ?authPopup=true override), the
// returning-redirect result provider, and the accidental-signup reversal
// (Google auto-creates accounts during signin attempts).

// Libraries
import { ACCOUNT_DISABLED } from '@omega.js/client/modules/disabled-account.js';
import omega from '@omega.js/web/runtime';
import { signInWithEmail } from '__main_assets__/js/libs/auth/email.js';
import { extractBlockingFunctionMessage, isUserError } from '__main_assets__/js/libs/auth/errors.js';
import { deleteAccidental, markOrphanedAccount } from '__main_assets__/js/libs/auth/orphan.js';
import { providerName } from '__main_assets__/js/libs/auth/provider-name.js';
import { followReturnUrl } from '__main_assets__/js/libs/auth/return-url.js';
import { pageOf } from '__main_assets__/js/libs/auth/routes.js';
import { isSomebodyElse } from '__main_assets__/js/libs/auth/somebody-else.js';
import { trackLogin, trackSignup } from '__main_assets__/js/libs/auth/tracking.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';

/* @dev-only:start */
// The import is inside the block, so production strips it with the simulation.
import { errorWithCode } from '@omega.js/client/modules/error-with-code.js';
/* @dev-only:end */

const logger = createLogger('auth:oauth');

// The providers a person signs in with, by Firebase's id: the class of each in the SDK
const SDK_CLASSES = {
  'google.com': 'GoogleAuthProvider',
  'facebook.com': 'FacebookAuthProvider',
  'twitter.com': 'TwitterAuthProvider',
  'github.com': 'GithubAuthProvider',
};

// Firebase's refusal of a provider whose address has an account that signs in another way
const ACCOUNT_EXISTS = 'auth/account-exists-with-different-credential';
const SIGN_IN_ANOTHER_WAY = 'An account already exists with the same email address but different sign-in credentials. Try signing in with a different provider.';

// The one-shot marker that says "this tab left for an OAuth redirect". Written
// before signInWithRedirect, read on the way back: a return with no redirect
// result means the credential never made it home, which is loud, not silent.
const REDIRECT_PENDING_KEY = 'omega:authRedirectPending';

/**
 * Popup or redirect? Redirect is the default (it survives strict popup blockers
 * and mobile webviews). Two cases MUST use the popup: `?authPopup=true`, the
 * manual override, and an iframe, where a top-level redirect is not ours to make.
 *
 * Development needs no popup: `omega dev` proxies the auth emulator under the
 * SITE origin. On the emulator's own port, storage partitioning would make
 * getRedirectResult() resolve null forever.
 */
export function shouldUseAuthPopup() {
  return new URL(window.location.href).searchParams.get('authPopup') === 'true'
    || window !== window.top;
}

// Storage denial (privacy modes, blocked third-party contexts) is an expected
// external condition, not our bug: the marker degrades to "no redirect was
// pending", which is exactly the pre-marker behavior.
function markPendingRedirect() {
  try {
    window.sessionStorage.setItem(REDIRECT_PENDING_KEY, String(Date.now()));
  } catch (e) {
    logger.warn('Could not mark the pending redirect:', e.message);
  }
}

function takePendingRedirect() {
  try {
    const pending = window.sessionStorage.getItem(REDIRECT_PENDING_KEY) !== null;
    window.sessionStorage.removeItem(REDIRECT_PENDING_KEY);

    return pending;
  } catch (e) {
    return false;
  }
}

/**
 * Whether an account was made by accident, for somebody who only meant to sign in. A website
 * with no backend has no server to ask for its deletion and no terms to hold, so it stays there.
 * @param {boolean} [isNewUser] - whether the sign-in made the account
 * @param {boolean} isSigningIn - whether the person was signing in, not up
 * @returns {boolean}
 */
function isAccidental(isNewUser, isSigningIn) {
  return isNewUser === true && isSigningIn && omega.config.backend === true;
}

/**
 * Google's signInWithPopup/Redirect auto-creates accounts. If a user lands on
 * /signin with a Google account that doesn't exist yet, Firebase creates one
 * before we can stop it. This reverses that: have the backend delete the account,
 * sign out, surface an inline error. Somebody another tab signs in meanwhile stays,
 * hears nothing of it, and is led on as anybody who signs in on this page.
 */
export async function reverseAccidentalSignup(ctx, newUser) {
  logger.warn('Reversing accidental signup from /signin (new Google account created with no consent on record)');

  // SYNCHRONOUSLY flag the reversal, or the listener in core/auth.js sees the
  // account about to be deleted and redirects before the user reads the inline
  // error. Cleared at the end, after the sign-out has fired the follow-up state change.
  window.__OMEGA_REVERSING_SIGNUP = true;

  try {
    await deleteAccidental(newUser.uid);
  } catch (e) {
    // A failed delete leaves a live account with no consent on record, and nothing
    // about the account says so later, so the uid is marked HERE, in the only place
    // that knows. libs/auth/orphan.js retries the delete on a later visit.
    logger.error('Failed to delete accidental account:', e);
    markOrphanedAccount(newUser.uid);
    omega.sentry.captureException(new Error('Failed to reverse accidental signup', { cause: e }));
  }

  const isOvertaken = await isSomebodyElse(newUser.uid);

  if (ctx.formManager) {
    if (!isOvertaken) {
      ctx.formManager.showError(`This account doesn't exist. Try signing up first or use a different account.`);
    }

    ctx.formManager.ready();
  }

  // Clear the flag now that the sign-out has fired its auth-state-change with
  // user=null. Future state changes (e.g. user re-clicks Continue with Google
  // after seeing the error) get normal listener processing.
  window.__OMEGA_REVERSING_SIGNUP = false;

  // The listener passed over whoever signed in meanwhile too, and Firebase tells nobody
  // twice: their account is landed again, and it leads them on
  if (isOvertaken) {
    await omega.auth.reload();
  }
}

/**
 * A refused provider sign-in whose address has an account. Firebase does not say whether that one
 * has a password, so the page names both ways on: the way the person signed in before, its
 * button as usable as ever, or the password, which the form's next submit hands to
 * connectPendingProvider().
 *
 * @param {object} ctx - the page's flow context; `ctx.pending` holds what waits to be connected
 * @param {Error} error - Firebase's refusal
 * @returns {Promise<string|null>} what the page asks, null when the refusal does not say enough
 */
async function askForPassword(ctx, error) {
  const sdk = await import('@firebase/auth');
  const email = error.customData?.email;
  const providerId = error.customData?._tokenResponse?.providerId;
  const credential = sdk[SDK_CLASSES[providerId]]?.credentialFromError(error);
  const $email = ctx.formManager.$form.querySelector('[name="email"]');
  const $password = ctx.formManager.$form.querySelector('[name="password"]');

  if (!email || !credential || !$email || !$password) {
    return null;
  }

  if (!ctx.pending) {
    // The form is closed while it works, and a closed field takes no focus. Opening says
    // `ready` a moment before its fields open, hence the wait
    ctx.formManager.on('statechange', async ({ state }) => {
      if (state === 'ready') {
        await null;
        $password.focus();
      }
    });
  }

  const name = providerName(providerId);
  ctx.pending = { email, credential, name };

  $email.value = email;
  $email.readOnly = true;
  $email.removeAttribute('autofocus');

  const question = `You already have an account with this address. Sign in the way you did before, or, if it has a password, enter it once and we connect ${name} to it.`;

  // The line under the heading stays on the page, where the notification goes away
  const $line = document.querySelector('.omega-auth__sub');
  if ($line) {
    $line.textContent = question;
  }

  return question;
}

/**
 * Sign in to the password account and connect the provider that waits (askForPassword).
 * A wrong password is told on its field and connects nothing.
 */
export async function connectPendingProvider(ctx, formData) {
  const { email, credential, name } = ctx.pending;

  // The listener in core/auth.js would leave the page the moment the password signs in, with
  // nothing connected yet. This handler leaves it itself
  window.__OMEGA_CONNECTING_PROVIDER = true;

  let user;

  try {
    user = await signInWithEmail(ctx, { email, password: formData.password }, { password: 'Incorrect password' });
  } catch (error) {
    window.__OMEGA_CONNECTING_PROVIDER = false;
    throw error;
  }

  try {
    const { linkWithCredential } = await import('@firebase/auth');
    await linkWithCredential(user, credential);
    ctx.formManager.showSuccess(`${name} is connected to your account.`);
  } catch (error) {
    // They are signed in to their own account all the same, and can connect it on the account page
    // By its code alone, in the report too: Firebase can put the address and the whole sign-in on the error
    const reason = error.code || error.message;
    logger.error(`Could not connect ${name}:`, reason);
    omega.sentry.captureException(new Error(`Failed to connect a pending provider: ${reason}`));
  }

  followReturnUrl();
}

/**
 * Process a returning OAuth redirect (or, in development only, the palette's
 * simulation of one). Returns true when a redirect result was handled — the
 * caller leaves the form disabled because navigation is imminent.
 */
export async function handleRedirectResult(ctx) {
  const url = new URL(window.location.href);

  // Read the marker first: this page load either follows a redirect we started
  // or it doesn't, and every path below consumes the answer exactly once.
  const hadPendingRedirect = takePendingRedirect();

  // Resolve the redirect result — either from Firebase or a dev simulation
  let result, additionalUserInfo;
  let simulateRedirect = null;

  /* @dev-only:start */
  // The dev palette's OAuth-redirect simulation. The read AND the fake result must
  // stay inside the block, or a visitor could drive the post-redirect path on the
  // live site.
  if (omega.isDevelopment()) {
    simulateRedirect = url.searchParams.get('_dev_simulateRedirect');
  }

  if (simulateRedirect) {
    logger.log('Simulating OAuth redirect result:', simulateRedirect);
    await new Promise(resolve => setTimeout(resolve, 2000));

    if (simulateRedirect !== 'error') {
      result = {
        user: { uid: 'dev-sim-uid', email: 'dev@test.local', providerData: [{ providerId: 'google.com' }] },
        providerId: 'google.com',
      };
      additionalUserInfo = { isNewUser: simulateRedirect === 'signup' };
    }
  }
  /* @dev-only:end */

  try {
    // INSIDE the try: getRedirectResult rejects when the server refused the signup
    // (a rate limit comes back as `auth/error-code:-47`). Outside it, nothing
    // would catch that, and the form would stay disabled behind its spinners with
    // no message at all.
    if (!simulateRedirect) {
      const { getAuth, getRedirectResult, getAdditionalUserInfo } = await import('@firebase/auth');
      const auth = getAuth();
      result = await getRedirectResult(auth);
      if (result?.user) {
        additionalUserInfo = getAdditionalUserInfo(result);
      }
    }

    /* @dev-only:start */
    if (simulateRedirect === 'error') {
      throw errorWithCode('Simulated: An account already exists with different credentials', ACCOUNT_EXISTS);
    }
    /* @dev-only:end */

    // Whether there is one, never what it holds: it is the person's whole sign-in
    logger.log('Redirect result:', Boolean(result));

    // If no result, return false to indicate no redirect was processed.
    // A tab that LEFT for an OAuth redirect must come back with a credential:
    // nothing means the provider handler never handed the event back, and the
    // page must say so instead of quietly presenting an empty form again.
    if (!result || !result.user) {
      if (hadPendingRedirect) {
        logger.error('Returned from an OAuth redirect with no result');
        omega.sentry.captureException(new Error('OAuth redirect returned no result'));
        ctx.formManager.showError('Sign-in did not complete. Please try again.');
      }

      return false;
    }

    logger.log(`Successfully authenticated via redirect: uid=${result.user.uid}`);

    // Determine the provider from the result
    const providerId = result.providerId || result.user.providerData?.[0]?.providerId || 'unknown';

    const isNewUser = additionalUserInfo?.isNewUser;
    const pagePath = document.documentElement.getAttribute('data-page-path');
    const isSignupPage = pageOf(pagePath || '') === '/signup';
    logger.warn('redirect isNewUser:', isNewUser, 'pagePath:', pagePath, 'isSignupPage:', isSignupPage, 'operationType:', result.operationType);

    // Google quirk: if a new account was auto-created during a signin attempt
    // (user came back from OAuth via the redirect path on /signin, not /signup),
    // reverse it: they have no consent on record.
    if (isAccidental(isNewUser, !isSignupPage)) {
      await reverseAccidentalSignup(ctx, result.user);
      return true;
    }

    // Somebody who has an account and presses the button on /signup is signing in
    if (isNewUser) {
      trackSignup(providerId, result.user);
      ctx.formManager.showSuccess('Account created successfully!');
    } else {
      trackLogin(providerId);
      ctx.formManager.showSuccess('Successfully signed in!');
    }

    /* @dev-only:start */
    // In simulation mode, handle the redirect ourselves since the auth
    // state listener won't fire (no real Firebase login happened).
    if (simulateRedirect) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      followReturnUrl();
    }
    /* @dev-only:end */

    // Return true to indicate redirect was successfully processed
    return true;
  } catch (error) {
    // Only capture unexpected errors to Sentry
    if (!isUserError(error.code)) {
      omega.sentry.captureException(new Error('Error handling redirect result', { cause: error }));
    }

    // Handle specific OAuth errors. Check blocking-function rejections FIRST —
    // those carry a custom message from @omega.js/backend (rate limit, disposable
    // email, etc.) that the user actually needs to see, hidden behind a generic
    // Firebase code.
    const blockingMessage = extractBlockingFunctionMessage(error);
    if (blockingMessage) {
      ctx.formManager.showError(blockingMessage);
    } else if (error.code === ACCOUNT_EXISTS) {
      ctx.formManager.showError(await askForPassword(ctx, error) || SIGN_IN_ANOTHER_WAY);
    } else if (error.code === 'auth/popup-blocked') {
      ctx.formManager.showError('Popup was blocked. Please allow popups for this site and try again.');
    } else if (error.code === 'auth/operation-not-allowed') {
      ctx.formManager.showError('This sign-in method is not enabled.');
    } else if (error.code === 'auth/user-disabled') {
      ctx.formManager.showError(ACCOUNT_DISABLED);
    } else if (error.code && error.code !== 'auth/cancelled-popup-request') {
      ctx.formManager.showError(`Authentication error: ${error.message}`);
    }

    // Return false on error so form becomes interactive for user to try again
    return false;
  }
}

/**
 * Sign in (or up) with an OAuth provider — popup when ctx.useAuthPopup,
 * redirect otherwise, with popup→redirect fallback on blockers.
 */
export async function signInWithProvider(ctx, providerId, action = 'signin') {
  try {
    if (!SDK_CLASSES[providerId]) {
      throw new Error(`Unsupported provider: ${providerId}`);
    }

    // Import Firebase auth functions and providers
    const sdk = await import('@firebase/auth');
    const { getAuth, signInWithPopup, signInWithRedirect, getAdditionalUserInfo } = sdk;

    const auth = getAuth();
    const provider = new sdk[SDK_CLASSES[providerId]]();

    // Somebody who switches accounts (switchAccount): Google signs its last account straight
    // back in unless it is asked to show the list
    if (providerId === 'google.com' && omega.storage.session.get('chooseAccount', false)) {
      provider.setCustomParameters({ prompt: 'select_account' });
    }

    // Use popup if query parameter is set, otherwise use redirect
    if (ctx.useAuthPopup) {
      try {
        // Try popup
        const result = await signInWithPopup(auth, provider);
        logger.log(`Successfully authenticated via popup: uid=${result.user.uid}`);

        // Track based on whether this is a new user. v9 modular SDK requires
        // getAdditionalUserInfo(result) — the legacy `result.additionalUserInfo`
        // direct property does NOT exist on UserCredential in v9+.
        const isNewUser = getAdditionalUserInfo(result)?.isNewUser;
        logger.warn('popup isNewUser:', isNewUser, 'action:', action);

        // Google quirk: signInWithPopup auto-creates accounts. If a brand-new visitor
        // clicks "Sign in with Google" on the SIGNIN page (not signup), reverse the
        // auto-creation: they have no consent on record and never asked to create one.
        if (isAccidental(isNewUser, action === 'signin')) {
          await reverseAccidentalSignup(ctx, result.user);
          return;
        }

        // Somebody who has an account and presses the button on /signup is signing in
        if (isNewUser) {
          trackSignup(providerId, result.user);
          ctx.formManager.showSuccess('Account created successfully!');
        } else {
          trackLogin(providerId);
          ctx.formManager.showSuccess('Successfully signed in!');
        }
      } catch (popupError) {
        // Check if popup was blocked or failed
        if (popupError.code === 'auth/popup-blocked' ||
            popupError.code === 'auth/popup-closed-by-user' ||
            popupError.code === 'auth/cancelled-popup-request') {

          logger.log('Popup failed, falling back to redirect:', popupError.code);

          // Fallback to redirect
          markPendingRedirect();
          await signInWithRedirect(auth, provider);
          // Note: This will redirect the user away from the page
          // The handleRedirectResult function will handle the result when they return
        } else {
          // Re-throw other errors
          throw popupError;
        }
      }
    } else {
      // Use redirect by default
      logger.log('Using redirect for authentication');
      markPendingRedirect();
      await signInWithRedirect(auth, provider);
      // Note: This will redirect the user away from the page
      // The handleRedirectResult function will handle the result when they return
    }
  } catch (error) {
    // A rejected signInWithRedirect never left the page — clear the pending
    // marker so the next plain load does not report a redirect that was
    // never in flight
    takePendingRedirect();

    // Only capture unexpected errors to Sentry
    if (!isUserError(error.code)) {
      omega.sentry.captureException(new Error('OAuth provider sign-in error', { cause: error }));
    }

    // Handle specific errors. Blocking-function rejections from @omega.js/backend
    // carry a custom message (rate limit, disposable email, etc.) that the user
    // needs to see — check those FIRST before generic Firebase codes.
    const blockingMessage = extractBlockingFunctionMessage(error);
    if (blockingMessage) {
      throw new Error(blockingMessage);
    } else if (error.code === ACCOUNT_EXISTS) {
      throw new Error(await askForPassword(ctx, error) || SIGN_IN_ANOTHER_WAY);
    } else if (error.code === 'auth/invalid-credential') {
      throw new Error('Invalid credentials. Please try again.');
    } else if (error.code === 'auth/operation-not-allowed') {
      throw new Error('This sign-in method is not enabled. Please contact support.');
    } else if (error.code === 'auth/user-disabled') {
      throw new Error(ACCOUNT_DISABLED);
    }

    throw error;
  }
}
