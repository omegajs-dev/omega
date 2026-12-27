/**
 * The page half of the account suites: a stored document as the page receives
 * it, a real `User` built the way the client builds the signed-in one. It is an
 * account that has signed up and agreed to the terms, unless the case says otherwise.
 */
import omega from '@omega.js/web/runtime';
import account from '../../../dist/vendor/account/index.js';
import { FINISHED } from '../../../dist/vendor/devkit/test/settled-doc.js';

/**
 * @param {object} document - the stored account document
 * @param {object} [identity] - the sign-in's view of the user
 * @returns {object} the `User`
 */
export function userOf(document, identity = { uid: 'u1' }) {
  return new account.User({ ...FINISHED, ...document }, identity);
}

/**
 * The same `User` as the person the page holds, `omega.auth.user`: a section that is handed them
 * by hand asks who is there once an answer has come.
 * @param {object} document
 * @param {object} [identity]
 * @returns {object} the `User`
 */
export function signedIn(document, identity) {
  omega.auth.user = userOf(document, identity);
  return omega.auth.user;
}
