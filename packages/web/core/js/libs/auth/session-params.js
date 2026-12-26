// URL-parameter session behaviors: ?authSignout=true, ?authCustomToken=…,
// ?authPrivateKey=…, and the move to the host a brand pins its sign-in to. The two
// credentials are out of the address by now (libs/auth/address-credentials.js).

// Libraries
import { resolvedBrandHost } from '@omega.js/client/modules/brand-host.js';
import { isSitePath } from '@omega.js/client/modules/site-path.js';
import omega from '@omega.js/web/runtime';
import { takeCredential } from '__main_assets__/js/libs/auth/address-credentials.js';
import { retryOrphanCleanup } from '__main_assets__/js/libs/auth/orphan.js';
import { followReturnUrl, readReturnUrl } from '__main_assets__/js/libs/auth/return-url.js';
import { trackLogin } from '__main_assets__/js/libs/auth/tracking.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';

const logger = createLogger('auth:session-params');

/**
 * After a sign-in by address that failed, its parameter already out of the address:
 * give the page back to the core/auth.js listener. That one passed over every account
 * state so far and Firebase tells none twice, so the state is landed again. Somebody
 * still signed in is sent on by it, and a sign-out it waited for is over.
 * Resolves true when the page is leaving.
 */
async function giveBackPage() {
  window.__OMEGA_CUSTOM_TOKEN_SIGNIN = false;

  return isSentOn(await omega.auth.reload());
}

/**
 * Whether the core/auth.js listener leads this person on from the page. It signs out one
 * whose account was refused, and one left over from a reversed signup (libs/auth/orphan.js):
 * both need the form.
 */
async function isSentOn(state) {
  return state.user.authenticated && !state.denied && !await retryOrphanCleanup(state);
}

/**
 * ?authSignout=true — sign out, then strip the param so reloads don't loop.
 */
export async function handleAuthSignout() {
  const url = new URL(window.location.href);
  const authSignout = url.searchParams.get('authSignout');

  if (authSignout !== 'true') {
    return;
  }

  try {
    logger.log('Signing out user due to authSignout=true parameter');

    // Tells the core/auth.js listener a signout is running, past the param strip
    // below. ONLY when somebody is signed in: with no user Firebase fires no state
    // change, so nothing would clear the flag and the next sign-in on this page
    // would be swallowed, stranding the user on /signin.
    if (omega.auth.user.authenticated) {
      window.__OMEGA_SIGNOUT_IN_PROGRESS = true;
    }

    await omega.auth.signOut();

    // Remove the authSignout parameter from URL to prevent sign-out loop
    url.searchParams.delete('authSignout');
    window.history.replaceState({}, document.title, url.toString());
  } catch (error) {
    // Failed sign-out: no signed-out state-change is coming, so clear the flag
    // ourselves rather than wedge the listener on every later state change.
    window.__OMEGA_SIGNOUT_IN_PROGRESS = false;

    logger.error('Error signing out:', error);
  }
}

/**
 * ?authCustomToken=… — admin impersonation / `omega auth:token` sign-in.
 * Returns true when a token was handled (the page is navigating away).
 */
export async function handleCustomTokenSignin() {
  const customToken = takeCredential('authCustomToken');

  if (!customToken) {
    return false;
  }

  try {
    logger.log('Signing in with custom token');

    // This handler leaves the page itself, once the NEW sign-in is done. Without the
    // flag, the core/auth.js listener leaves for whoever was signed in already. No
    // clear on success: the page navigates away.
    window.__OMEGA_CUSTOM_TOKEN_SIGNIN = true;

    const { getAuth, signInWithCustomToken } = await import('@firebase/auth');
    const auth = getAuth();

    const userCredential = await signInWithCustomToken(auth, customToken);
    logger.log('Custom token sign-in successful:', userCredential.user.email || userCredential.user.uid);

    trackLogin('custom-token');

    followReturnUrl();
    return true;
  } catch (error) {
    omega.sentry.captureException(new Error('Custom token sign-in error', { cause: error }));
    logger.error('Custom token sign-in failed:', error);

    omega.utilities.showNotification(
      `Custom token sign-in failed: ${error.message || 'Invalid or expired token'}`,
      { type: 'danger', timeout: 8000 }
    );
    return giveBackPage();
  }
}

/**
 * ?authPrivateKey=… — sign-in from a DURABLE url (an OBS dock, a kiosk, a
 * bookmark). The custom tokens above expire in an hour; an `api.privateKey`
 * does not, so this lane trades the key for a fresh custom token at
 * `POST /omega/user/token` on every load.
 * Returns true when a key was handled (the page is navigating away).
 */
export async function handlePrivateKeySignin() {
  const privateKey = takeCredential('authPrivateKey');

  if (!privateKey) {
    return false;
  }

  try {
    // Never the key itself: it is a credential sitting in a url somebody saved,
    // and a console line is the easiest place for it to leak from.
    logger.log('Signing in with private key');

    // Same deal as the custom-token lane above, and the SAME flag: what this
    // handler ends up doing IS a custom-token sign-in, and the core/auth.js
    // listener must not race it with its authenticated-default redirect.
    window.__OMEGA_CUSTOM_TOKEN_SIGNIN = true;

    // `auth: false` because the key IS the credential — the default lane would
    // overwrite this header with the (absent) signed-in user's ID token.
    const response = await omega.request('/omega/user/token', {
      method: 'POST',
      auth: false,
      headers: { Authorization: `Bearer ${privateKey}` },
    });

    const customToken = response?.token;

    if (!customToken) {
      throw new Error('No token received from server');
    }

    const { getAuth, signInWithCustomToken } = await import('@firebase/auth');
    const auth = getAuth();

    const userCredential = await signInWithCustomToken(auth, customToken);
    logger.log('Private key sign-in successful:', userCredential.user.email || userCredential.user.uid);

    trackLogin('private-key');

    followReturnUrl();
    return true;
  } catch (error) {
    omega.sentry.captureException(new Error('Private key sign-in error', { cause: error }));
    logger.error('Private key sign-in failed:', error);

    omega.utilities.showNotification(
      `Private key sign-in failed: ${error.message || 'Invalid or expired key'}`,
      { type: 'danger', timeout: 8000 }
    );
    return giveBackPage();
  }
}

/**
 * An address to come back to, as the brand's own host reads it: one on the host
 * being left moves there, as the page itself does. A path names no host.
 */
function onBrandHost(address, brandHost) {
  const url = new URL(siteUrl(address), window.location.origin);

  if (isSitePath(address) || url.host !== window.location.host) {
    return address;
  }

  url.hostname = brandHost;
  return url.href;
}

/**
 * Brands can pin auth to their own host (auth.config.allowSubdomainAuth:
 * false): a page on a subdomain of the brand's host is sent to that host, path
 * and query kept, and the address to come back to with it, since the tab's
 * storage does not cross to another host. Resolves true when redirecting.
 */
export async function checkSubdomainAuth() {
  // Get the allowSubdomainAuth config value (defaults to true if not set)
  const allowSubdomainAuth = omega.config.auth?.config?.allowSubdomainAuth ?? true;

  // A subdomain of the brand's OWN host, never of an apex worked out here: any
  // other host (localhost, a preview) stays. No known brand host matches nothing.
  const hostname = window.location.hostname;
  const brandHost = resolvedBrandHost(omega.config);
  const isSubdomain = brandHost !== '' && hostname.endsWith(`.${brandHost}`);

  // Log relevant info
  logger.log('checkSubdomainAuth - hostname:', hostname, 'brandHost:', brandHost, 'isSubdomain:', isSubdomain, 'allowSubdomainAuth:', allowSubdomainAuth);

  // If subdomain auth is allowed, no need to redirect regardless of current domain
  if (allowSubdomainAuth) {
    return false;
  }

  // If not a subdomain, no need to redirect
  if (!isSubdomain) {
    return false;
  }

  // The page before is kept once the first account state lands
  const state = await new Promise((resolve) => omega.auth.listen({ once: true }, resolve));
  if (await isSentOn(state)) {
    return true;
  }

  // Redirect to the brand's host
  const currentUrl = new URL(window.location.href);
  const returnUrl = readReturnUrl();
  currentUrl.hostname = brandHost;

  if (returnUrl) {
    currentUrl.searchParams.set('returnUrl', onBrandHost(returnUrl, brandHost));
  }

  // Log the page alone, never the address it carries
  logger.log('Redirecting to the brand host for authentication:', `${currentUrl.origin}${currentUrl.pathname}`);

  // Perform the redirect
  window.location.href = currentUrl.href;

  // Stop further execution
  return true;
}
