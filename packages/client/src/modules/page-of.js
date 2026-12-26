/**
 * The ONE home of how a translated copy of a page is told from the page itself: it
 * stands under its language, `/es/signin`. @omega.js/web's sign-in pages read it, and
 * the route the extension signs in through.
 */

// What a translated copy stands under: /es/signin
const LANGUAGE = /^\/[a-z]{2}(?:-[a-z]{2,4})?(?=\/)/i;

/**
 * The page a route leads to, whatever the language of the copy: `/es/terms/` is `/terms`.
 * @param {string} route - a path without the site's base path
 * @returns {string}
 */
export function pageOf(route) {
  return route.replace(LANGUAGE, '').replace(/\/$/, '');
}
