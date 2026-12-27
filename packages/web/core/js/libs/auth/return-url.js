// The one way back after a sign-in. Any page names the page to come back to in
// `returnUrl`, on a link to an auth page (a page whose policy is
// `unauthenticated`). That page keeps it for the browser tab, so no link carries it
// on, and every way of signing in ends in followReturnUrl(): it checks the address,
// forgets the tab's copy and leaves the page.

// Libraries
import omega from '@omega.js/web/runtime';
import { forgetSignIn } from '__main_assets__/js/libs/auth/arrival.js';
import { isAuthRoute } from '__main_assets__/js/libs/auth/routes.js';
import { signInAddress } from '__main_assets__/js/libs/auth/sign-in-address.js';
import { createLogger } from '__main_assets__/js/libs/logger.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';

const logger = createLogger('auth:return-url');

// Where this page left for. The account state can be heard twice before the
// browser is gone, and by then the tab's copy is forgotten.
let leftFor = null;

/** The query of the address bar, as it stands now. */
function addressParams() {
  return new URL(window.location.href).searchParams;
}

/**
 * Whether a path is one of Firebase's own: the sign-in helpers a build ships, or
 * the auth emulator's pages, which `omega dev` proxies under the site's origin.
 */
function isFirebasePath(pathname) {
  return pathname.startsWith('/__/')
    || (omega.config.dev?.authEmulatorProxy === true && pathname.startsWith('/emulator/'));
}

/** The paths of the auth pages this tab has opened, a brand's own among them. */
function authPagesOpened() {
  return omega.storage.session.get('authPages', []);
}

/**
 * Save the address bar's `returnUrl` for the tab, when there is one. Called the
 * moment an auth page opens. A newer address replaces an older one.
 */
export function keepReturnUrl() {
  const params = addressParams();
  const { pathname } = window.location;

  if (params.has('returnUrl')) {
    omega.storage.session.set('returnUrl', params.get('returnUrl'));
  }

  // The next auth page reads it: only the page itself knows its policy, and a brand's
  // own auth page is no more a page to come back to than omega's
  if (!authPagesOpened().includes(pathname)) {
    omega.storage.session.set('authPages', [...authPagesOpened(), pathname]);
  }
}

/**
 * Save the page the visitor came from, for a sign-in link that names no page.
 * Called once an auth page hears that nobody is signed in. A page on another site,
 * one of Firebase's own and one the browser does not name change nothing.
 */
export function keepPageBefore() {
  if (addressParams().has('returnUrl') || !document.referrer) {
    return;
  }

  const before = new URL(document.referrer);
  const root = siteUrl('/');

  if (before.origin !== window.location.origin || !before.pathname.startsWith(root) || isFirebasePath(before.pathname)) {
    return;
  }

  // An auth page hands its own address on, so "Sign up" in a new tab still leads back
  if (before.searchParams.has('returnUrl')) {
    omega.storage.session.set('returnUrl', before.searchParams.get('returnUrl'));
    return;
  }

  // The routes tell for a tab that has opened no auth page yet, and for the short links
  if (!authPagesOpened().includes(before.pathname) && !isAuthRoute(before.pathname.slice(root.length - 1))) {
    omega.storage.session.set('returnUrl', before.href);
  }
}

/**
 * The address to come back to, checked now, whatever wrote it. An address bar that
 * has a `returnUrl` decides alone, even when it is refused; without one, the tab's.
 * @returns {string|null} null when there is none, or when it is refused
 */
export function readReturnUrl() {
  const params = addressParams();
  const address = params.has('returnUrl')
    ? params.get('returnUrl')
    : omega.storage.session.get('returnUrl', null);

  return omega.isValidRedirectUrl(address) ? address : null;
}

/**
 * Leave the page for the address to come back to, or for the page's own
 * `redirects.authenticated` when there is none, and forget the tab's copy. It
 * REPLACES this page, so Back never shows a sign-in form to someone signed in.
 * @param {function(URL): void} [prepare] - changes the address before the page
 *   leaves; what it adds may be a credential, so it is never logged
 * @returns {string|null} the address the page went to, null when it names none to go to
 */
export function followReturnUrl(prepare) {
  if (!leftFor) {
    const address = readReturnUrl() || omega.config.auth.config.redirects.authenticated;

    if (!address) {
      return null;
    }

    // A path is a route of the site, so it goes under the path the site is
    // mounted at. A whole address is left as it is.
    leftFor = new URL(siteUrl(address), window.location.origin).href;
  }

  ['returnUrl', 'chooseAccount', 'authPages'].forEach((key) => omega.storage.session.remove(key));

  const destination = new URL(leftFor);
  // The path alone: a whole address can carry a credential in its query
  logger.log('Leaving for:', destination.pathname);

  // They signed in for an app or another site, not to stay on this one
  if (destination.origin !== window.location.origin) {
    forgetSignIn();
  }

  prepare?.(destination);
  window.location.replace(destination.href);

  return destination.href;
}

/**
 * Leave the page to sign in as somebody else: `/signin` signs this person out and leads back
 * to this whole address. The tab remembers that another account was asked for, so Google
 * shows its list there (oauth.js).
 */
export function switchAccount() {
  const signinUrl = signInAddress();
  signinUrl.searchParams.set('authSignout', 'true');

  omega.storage.session.set('chooseAccount', true);
  window.location.href = signinUrl.href;
}
