// The routes omega's own sign-in pages stand at, and the short links that lead to
// them. The one home of both. A brand's own auth page has its `unauthenticated`
// policy to say so, and is in no list.
import { pageOf } from '@omega.js/client/modules/page-of.js';

export { pageOf };

/** omega's sign-in pages, as `data-page-path` spells them. */
export const AUTH_PAGES = ['/signin', '/signup', '/reset'];

// Redirect pages, so they carry no auth policy that could tell
const SHORT_LINKS = ['/login', '/join', '/register', '/forgot', '/recover', '/reset-password', '/change-password'];

/**
 * Whether a route is one of omega's sign-in pages or a short link to one, a
 * translated copy included.
 * @param {string} route - a path without the site's base path
 * @returns {boolean}
 */
export function isAuthRoute(route) {
  const page = pageOf(route);

  return AUTH_PAGES.includes(page) || SHORT_LINKS.includes(page);
}
