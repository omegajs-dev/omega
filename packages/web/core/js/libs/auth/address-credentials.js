// What a page can be opened with that nobody else may read: a sign-in by address
// (`?authCustomToken=…`, `?authPrivateKey=…`, libs/auth/session-params.js), the token
// `/token` leaves in its own address for the extension, and the values of two pages' own
// links. Each is taken out of the address as this module loads, and core/auth.js imports it
// into every page, so nothing a page runs sees one there: Google, Meta and TikTok count the
// address, and the visit's first page is kept.

// Libraries
import { pageOf } from '__main_assets__/js/libs/auth/routes.js';

// A sign-in this page still has to make
const SIGN_INS = ['authCustomToken', 'authPrivateKey'];

// The token of an earlier "Allow" is not this visit's to hand out
const LEFTOVERS = ['authToken'];

// What a page's own link carries, by page: these are common words, and any other page keeps
// its own `code` or `email`
const LINKS = {
  '/connections/callback': ['code', 'state'],
  '/portal/email-preferences': ['email', 'sig'],
};

const held = takeOutOfAddress();

function takeOutOfAddress() {
  const url = new URL(window.location.href);
  const { state } = window.history;
  const ofLink = LINKS[pageOf(document.documentElement.dataset.pagePath || '')] || [];
  const read = (names) => Object.fromEntries(names
    .filter((name) => url.searchParams.has(name))
    .map((name) => [name, url.searchParams.get(name)]));

  const once = read([...SIGN_INS, ...LEFTOVERS]);
  const link = read(ofLink);
  const found = Object.keys({ ...once, ...link });
  const isLink = Object.keys(link).length > 0;

  // Asked first: a delete writes the query anew, changed or not
  if (found.length > 0) {
    found.forEach((name) => url.searchParams.delete(name));

    // A link is good for more than one load, so a reload finds its values beside the address
    window.history.replaceState(isLink ? { ...state, link } : state, '', url.href);
  }

  return { ...once, ...(isLink ? link : state?.link) };
}

/**
 * Whether this page was opened to sign somebody in, and has not begun to.
 * @returns {boolean}
 */
export function holdsSignIn() {
  return SIGN_INS.some((name) => held[name]);
}

/**
 * Take a value the page was opened with: each is used once.
 * @param {string} name - its name in the address
 * @returns {string|null} null when it has none
 */
export function takeCredential(name) {
  const value = held[name] || null;
  delete held[name];

  return value;
}
