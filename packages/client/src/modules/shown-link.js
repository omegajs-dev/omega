/**
 * The ONE home of how a log names a link: up to its `?` or `#`. What stands behind
 * can be a sign-in token, or a secret of a brand's own links under any name.
 */

// Two letters or more before the colon: `C:\app#1` is a folder on Windows
const LINK = /^[a-z][a-z0-9+.-]+:/i;

/**
 * A link as a log may name it.
 * @param {string} text - a link, or one part of an app's start line
 * @returns {string} the link up to its `?` or `#`, any other text unchanged
 */
export function shownLink(text) {
  return LINK.test(text) ? text.split(/[?#]/, 1)[0] : text;
}
