import { shownLink } from '@omega.js/client/modules/shown-link.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';
import { identify } from '__main_assets__/js/libs/analytics.js';
import { holdsSignIn } from '__main_assets__/js/libs/auth/address-credentials.js';
import { retryOrphanCleanup } from '__main_assets__/js/libs/auth/orphan.js';
import { followReturnUrl, keepPageBefore, keepReturnUrl, readReturnUrl } from '__main_assets__/js/libs/auth/return-url.js';
import { pageOf } from '__main_assets__/js/libs/auth/routes.js';
import { claimTicks, isOpenBeforeTerms } from '__main_assets__/js/libs/auth/terms.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';

const logger = createLogger('auth');

// Auth Module
export default function ({ omega }) {
  // Get auth policy
  const config = omega.config.auth.config;
  const policy = config.policy;
  const requiredRoles = config.roles || null;

  // Skip auth module entirely if policy is disabled (e.g., vert iframes)
  if (policy === 'disabled') {
    return;
  }

  const authenticated = config.redirects.authenticated;
  const unauthenticated = config.redirects.unauthenticated;
  const pagePath = document.documentElement.getAttribute('data-page-path') || '';

  // Log policy
  logger.log('policy:', policy, {
    authenticated,
    unauthenticated,
    roles: requiredRoles,
  });

  // LEGACY: Handle desktop app auth params (e.g. ?destination=appscheme://page&source=app)
  // TODO: Remove this call AND the _legacyTranslateAppAuth function when legacy desktop app support is dropped
  _legacyTranslateAppAuth();

  // An auth page keeps the address to come back to for the tab the moment it opens
  if (policy === 'unauthenticated') {
    keepReturnUrl();
  }

  // The pages somebody signs in through, `/token` among them, load again when Back
  // brings them out of the browser's cache: such a page still holds the account
  // state it was left with, so it would show its form to somebody signed in since.
  if (policy === 'unauthenticated' || pageOf(pagePath) === '/token') {
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) {
        window.location.reload();
      }
    });
  }

  // Track if we just signed out to avoid redirect loops
  let justSignedOut = false;

  // Who this page has met, `{ uid, isHandled }`, and whether the leftover check below dealt
  // with them (null until it is asked); null while nobody is signed in
  let met = null;

  // Setup Auth listener: it runs at every change of the account, in the middle of a visit too
  try {
    omega.auth.listen({}, async (state) => {
      const user = state.user;
      const url = new URL(window.location.href);
      const authSignout = url.searchParams.get('authSignout');

      // Log
      logger.log('state changed:', state);

      // A reverse-signup is in progress (libs/auth/oauth.js#reverseAccidentalSignup
      // sets and clears the flag). Without this, the account about to be deleted
      // would trigger the policy redirect BEFORE the user sees the inline error
      // on /signin.
      if (window.__OMEGA_REVERSING_SIGNUP) {
        logger.warn('Skipping state-change processing — reverse-signup in progress');
        return;
      }

      // Same courtesy for a sign-in by address (libs/auth/session-params.js), which
      // leaves the page itself: somebody else may be signed in already, and their
      // state can land before that handler runs, so one still to come is asked for too.
      // A sign-in that fails lands the state again, so none passed over here is lost.
      if (window.__OMEGA_CUSTOM_TOKEN_SIGNIN || (policy === 'unauthenticated' && holdsSignIn())) {
        logger.warn('Skipping state-change processing: a sign-in by address owns navigation');
        return;
      }

      // And for a provider being connected to the password account somebody just signed in to
      // (libs/auth/oauth.js#connectPendingProvider), which leaves the page once it is
      if (window.__OMEGA_CONNECTING_PROVIDER) {
        logger.warn('Skipping state-change processing: a provider is being connected');
        return;
      }

      // Attach (or clear) the analytics identity for everything counted after
      identify(user);

      // Check if we're in the process of signing out
      if (authSignout === 'true' && user.authenticated) {
        // Mark that we're about to sign out
        justSignedOut = true;
        return; // Let pages.js handle the signout
      }

      // The URL check above is not enough: handleAuthSignout (libs/auth/session-params.js)
      // strips ?authSignout as soon as signOut() resolves, and a STALE signed-in
      // state-change processed AFTER that strip would redirect off the page. The
      // flag survives the strip, so it decides instead.
      if (window.__OMEGA_SIGNOUT_IN_PROGRESS) {
        if (user.authenticated) {
          // Stale signed-in event, signout still propagating — same deal as above.
          logger.warn('Skipping state-change processing — signout in progress');
          justSignedOut = true;
          return;
        }

        // The signed-out event we were waiting for: clear the flag and fall through
        // to the normal unauthenticated handling (justSignedOut + returnUrl).
        window.__OMEGA_SIGNOUT_IN_PROGRESS = false;
      }

      // Handle authentication state changes and page policies
      if (user.authenticated) {
        // User is authenticated

        // Rules refused the account read: a REAL failure, so sign the user out and
        // say so. Only the explicit denied signal from @omega.js/client decides
        // it, NEVER an empty account: a doc not written yet is the normal state
        // for the seconds after a signup.
        if (state.denied) {
          logger.warn('Signing out user whose account read was denied');
          await omega.auth.signOut();
          omega.utilities.showNotification(
            `Couldn't load your account. Please sign in again.`,
            { type: 'danger', timeout: 8000 }
          );
          return;
        }

        const isNew = met?.uid !== user.uid;

        if (isNew) {
          met = { uid: user.uid, isHandled: null };
        }

        // The failed-delete backstop (libs/auth/orphan.js), once for each person, at the first
        // account that was read. True means the user was deleted or signed out, so the policy
        // below may not run, for a change that comes while it is on its way either.
        if (!state.stale) {
          met.isHandled ??= retryOrphanCleanup(state);
        }

        if (await met.isHandled) {
          return;
        }

        // The backend says this person has not agreed to the terms, the one word that counts
        // (never time, a missing record or a failed read): they agree first, whatever page
        // this is, and /agree leads back to the whole address
        if (state.termsRequired && !isOpenBeforeTerms(pagePath)) {
          redirect('/agree', addressToReturn(url));
          return;
        }

        // Prompt for push notification subscription (fire-and-forget), once for each person
        if (isNew) {
          omega.notifications.subscribe().catch((e) => {
            logger.warn('Notification subscribe failed:', e.message);
          });
        }

        // Check if page requires user to be unauthenticated (e.g., signin page)
        if (policy === 'unauthenticated') {
          // The ticks of a sign-up belong to the account that just appeared here, and the
          // next page sends them (@omega.js/client's modules/activity.js)
          if (pageOf(pagePath) === '/signup') {
            claimTicks(user.uid);
          }

          followReturnUrl();
          return;
        }

        // Check if page requires specific roles (e.g., admin: true). An account that could not
        // be read says nothing about them, and the backend guards the page's data itself
        if (requiredRoles && !state.stale && !hasRequiredRoles(user, requiredRoles)) {
          logger.warn('User missing required roles:', requiredRoles);
          redirect(authenticated);
          return;
        }
      } else {
        // User is not authenticated
        met = null;

        // If we just signed out and the ADDRESS has a returnUrl, stay on the page.
        // The tab's kept one says nothing about this sign-out.
        if (justSignedOut && url.searchParams.has('returnUrl') && readReturnUrl()) {
          justSignedOut = false; // Reset flag
          return; // Stay on current page to allow re-authentication
        }

        // Check if page requires authentication (e.g., account page)
        if (policy === 'authenticated') {
          redirect(unauthenticated, addressToReturn(url));
        }

        // A sign-in link that named no page leads back to the one it sits on
        if (policy === 'unauthenticated') {
          keepPageBefore();
        }
      }
    });
  } catch (e) {
    logger.warn('Error setting up auth listener:', e);

    return;
  }
}

// Check if the user has all required roles
function hasRequiredRoles(user, requiredRoles) {
  return Object.keys(requiredRoles).every((role) => {
    return user.roles[role] === requiredRoles[role];
  });
}

// Redirect function
function redirect(url, returnUrl) {
  if (!url) {
    return;
  }

  // Set the returnUrl to the current URL
  // The policy's routes are site-relative ('/signin'), so they resolve against
  // the path the site is mounted under, not the domain root
  const newURL = new URL(siteUrl(url), window.location.origin);

  // Attach return URL
  if (returnUrl) {
    newURL.searchParams.set('returnUrl', returnUrl);
  }

  // Log the route alone: the returnUrl is this page's whole address, and an address
  // can carry a credential in its query
  logger.log('Redirecting to:', newURL.pathname);

  // Redirect to the new URL
  window.location.href = newURL;
}

/**
 * This page's whole address, to come back to. `/token` leaves a sign-in token in its own
 * for the extension, and that is not handed on: another page's address and its history
 * would hold it.
 * @param {URL} url
 * @returns {string}
 */
function addressToReturn(url) {
  const address = new URL(url);

  // Asked first: a delete writes the query anew, changed or not
  if (address.searchParams.has('authToken')) {
    address.searchParams.delete('authToken');
  }

  return address.href;
}

// LEGACY: Translate older desktop app auth params to this page's format
// Legacy apps send: ?destination=appscheme://page&source=app&signout=true&cb=timestamp
// This page reads: ?returnUrl=...&authSignout=true
// TODO: Remove this function AND its call above when legacy desktop app support is dropped
function _legacyTranslateAppAuth() {
  const url = new URL(window.location.href);
  const destination = url.searchParams.get('destination');
  const source = url.searchParams.get('source');

  if (source !== 'app' || !destination) {
    return;
  }

  // Chain through /token page to generate a custom token before redirecting to the app
  const tokenPageUrl = new URL(siteUrl('/token'), window.location.origin);
  tokenPageUrl.searchParams.set('returnUrl', destination);
  url.searchParams.set('returnUrl', tokenPageUrl.toString());

  // Translate signout param
  if (url.searchParams.get('signout') === 'true') {
    url.searchParams.set('authSignout', 'true');
  }

  // Clean up legacy params and update URL
  url.searchParams.delete('destination');
  url.searchParams.delete('source');
  url.searchParams.delete('signout');
  url.searchParams.delete('cb');
  window.history.replaceState({}, '', url.toString());

  logger.log('Translated legacy app params:', shownLink(url.toString()));
}
