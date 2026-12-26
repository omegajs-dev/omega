/**
 * The page half of the account suites: a stored document as the page receives
 * it, a real `User` built the way the client builds the signed-in one. It is an
 * account that has signed up and agreed to the terms, unless the case says otherwise.
 */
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
