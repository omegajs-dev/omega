/**
 * The page half of the account suites: a stored document as the page receives
 * it, a real `User` built the way the client builds the signed-in one.
 */
import account from '../../../dist/vendor/account/index.js';

/**
 * @param {object} document - the stored account document
 * @param {object} [identity] - the sign-in's view of the user
 * @returns {object} the `User`
 */
export function userOf(document, identity = { uid: 'u1' }) {
  return new account.User(document, identity);
}
