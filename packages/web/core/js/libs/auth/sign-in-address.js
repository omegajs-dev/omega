// The address a sign-in starts at, from any page: `/signin`, with this page to come back to.
// The runtime (runtime/omega.js) loads it outside a bundle too, so it imports by path alone.
import { siteUrl } from '../path-prefix.js';

/**
 * A page's whole address, to come back to. `/token` leaves a sign-in token in its own for the
 * extension, and that is not handed on: another page's address and its history would hold it.
 * @param {string|URL} url
 * @returns {string}
 */
export function addressToReturn(url) {
  const address = new URL(url);

  // Asked first: a delete writes the query anew, changed or not
  if (address.searchParams.has('authToken')) {
    address.searchParams.delete('authToken');
  }

  return address.href;
}

/**
 * The brand's sign-in page, under the path the site is mounted at, which leads back to this
 * whole address.
 * @returns {URL}
 */
export function signInAddress() {
  const address = new URL(siteUrl('/signin'), window.location.origin);

  address.searchParams.set('returnUrl', addressToReturn(window.location.href));

  return address;
}
