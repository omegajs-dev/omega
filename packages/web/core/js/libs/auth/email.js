// Email/password flows: signin, signup (with the already-in-use auto-signin
// courtesy), and password reset. Every handler reports through ctx.formManager.

// Libraries
import { ACCOUNT_DISABLED } from '@omega.js/client/modules/disabled-account.js';
import { extractBlockingFunctionMessage, isPasswordError, passwordErrorMessage } from '__main_assets__/js/libs/auth/errors.js';
import { readReturnUrl } from '__main_assets__/js/libs/auth/return-url.js';
import { trackLogin, trackSignup, trackPasswordReset } from '__main_assets__/js/libs/auth/tracking.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';

const logger = createLogger('auth:email');

// Firebase's refusals of the page a reset mail leads on to, such as a host the
// project does not list. They say nothing about the email address.
const CONTINUE_PAGE_REFUSED = ['auth/unauthorized-continue-uri', 'auth/invalid-continue-uri', 'auth/missing-continue-uri'];

async function attemptEmailSignIn(email, password) {
  const { getAuth, signInWithEmailAndPassword } = await import('@firebase/auth');
  const auth = getAuth();
  const userCredential = await signInWithEmailAndPassword(auth, email, password);
  return userCredential;
}

// Firebase does not say which of the two is wrong, so both fields do
const WRONG_LOGIN = { email: 'Incorrect email or password', password: 'Incorrect email or password' };

export async function handleEmailSignin(ctx, formData) {
  await signInWithEmail(ctx, formData);

  ctx.formManager.showSuccess('Successfully signed in!');
}

/**
 * Sign in to a password account, every refusal told on the form.
 * @param {object} ctx - the page's flow context
 * @param {{ email: string, password: string }} formData - the submit's data (already validated)
 * @param {object} [wrong] - what each field says to a wrong login, by field name
 * @returns {Promise<object>} the Firebase user
 */
export async function signInWithEmail(ctx, formData, wrong = WRONG_LOGIN) {
  const email = formData.email?.trim() || '';
  const password = formData.password || '';

  logger.log('Attempting email sign-in');

  try {
    const userCredential = await attemptEmailSignIn(email, password);

    trackLogin('email');

    return userCredential.user;
  } catch (error) {
    // Blocking-function rejections from @omega.js/backend's before-signin
    // (rate limit, etc.) — surface the @omega.js/backend-side message instead
    // of the opaque auth/internal-error.
    const blockingMessage = extractBlockingFunctionMessage(error);
    if (blockingMessage) {
      throw new Error(blockingMessage);
    }

    // Firebase intentionally collapses wrong-email and wrong-password into a
    // single `auth/invalid-credential` to prevent email enumeration.
    if (error.code === 'auth/invalid-credential' || error.code === 'auth/wrong-password' || error.code === 'auth/user-not-found') {
      ctx.formManager.throwFieldErrors(wrong);
    }

    // Password-format errors on the password field (e.g. missing).
    if (isPasswordError(error.code)) {
      ctx.formManager.throwFieldErrors({ password: passwordErrorMessage(error) });
    }

    // Bad email format → email field.
    if (error.code === 'auth/invalid-email') {
      ctx.formManager.throwFieldErrors({ email: 'Please enter a valid email address' });
    }

    if (error.code === 'auth/user-disabled') {
      throw new Error(ACCOUNT_DISABLED);
    }

    throw error;
  }
}

export async function handleEmailSignup(ctx, formData) {
  // Use the form data passed from the submit event (already validated)
  const email = formData.email?.trim() || '';
  const password = formData.password || '';

  const { getAuth, createUserWithEmailAndPassword } = await import('@firebase/auth');
  const auth = getAuth();

  try {
    const userCredential = await createUserWithEmailAndPassword(auth, email, password);

    trackSignup('email', userCredential.user);

    ctx.formManager.showSuccess('Account created successfully!');
  } catch (error) {
    // Handle Firebase-specific errors
    if (error.code === 'auth/email-already-in-use') {
      // Try to sign in with the same credentials
      try {
        logger.log('Email already in use, attempting to sign in instead');

        await attemptEmailSignIn(email, password);

        // Track this as a login instead of signup
        trackLogin('email');

        ctx.formManager.showSuccess('Successfully signed in!');
        return;
      } catch (signInError) {
        // The account is theirs, and turned off
        if (signInError.code === 'auth/user-disabled') {
          throw new Error(ACCOUNT_DISABLED);
        }

        // Couldn't auto-sign-them-in — surface inline on the email field so
        // the user sees exactly which input is the problem.
        ctx.formManager.throwFieldErrors({ email: 'An account with this email already exists' });
      }
    }

    // Blocking-function rejections from @omega.js/backend (rate limit,
    // disposable email, etc.) — surface the @omega.js/backend-side message
    // instead of the opaque auth/internal-error.
    const blockingMessage = extractBlockingFunctionMessage(error);
    if (blockingMessage) {
      throw new Error(blockingMessage);
    }

    // Password-specific Firebase errors should land on the password field, not
    // the form-level banner — gives the user a clear "fix this input" signal.
    if (isPasswordError(error.code)) {
      ctx.formManager.throwFieldErrors({ password: passwordErrorMessage(error) });
    }

    // Re-throw the error to be handled by the form handler
    throw error;
  }
}

/**
 * Ask Firebase for the reset mail. With an address to come back to, the mail's own
 * link leads on to /signin carrying it, so it holds on another device too.
 */
async function sendResetMail(email) {
  const { getAuth, sendPasswordResetEmail } = await import('@firebase/auth');
  const auth = getAuth();
  const returnUrl = readReturnUrl();

  if (!returnUrl) {
    await sendPasswordResetEmail(auth, email);
    return;
  }

  const signinUrl = new URL(siteUrl('/signin'), window.location.origin);
  signinUrl.searchParams.set('returnUrl', returnUrl);

  try {
    await sendPasswordResetEmail(auth, email, { url: signinUrl.href });
  } catch (error) {
    if (!CONTINUE_PAGE_REFUSED.includes(error.code)) {
      throw error;
    }

    logger.warn('Firebase refused the page to go on to, sending the mail without it:', error.code);
    await sendPasswordResetEmail(auth, email);
  }
}

export async function handlePasswordReset(ctx, formData) {
  // Use the form data passed from the submit event (already validated)
  const email = formData.email?.trim() || '';

  try {
    await sendResetMail(email);

    trackPasswordReset();

    ctx.formManager.showSuccess(`Password reset email sent to ${email}. Please check your inbox.`);
  } catch (error) {
    // Handle Firebase-specific errors
    if (error.code === 'auth/user-not-found') {
      // For security, we don't reveal if the user exists
      // Still show success to prevent email enumeration
      trackPasswordReset(email); // Track as success for security
      ctx.formManager.showSuccess(`If an account exists for ${email}, a password reset email has been sent.`);
      return;
    }

    // Re-throw the error to be handled by the form handler
    throw error;
  }
}
