// Who an answer finds on the page: another person can sign in while it is on its way.
import omega from '@omega.js/web/runtime';

/**
 * Whether the person who asked is the one signed in now, for an answer that is drawn, opened or kept.
 * One who is still signing in is waited for: the page can show their saved account already, while
 * `omega.auth.user` is the person before.
 * @param {string|null} uid - who asked, null for nobody signed in
 * @returns {Promise<boolean>}
 */
export async function isStillHere(uid) {
  return (await omega.auth.getUser()).uid === uid;
}

/**
 * Whether somebody else has signed in since, for work that ends the session once it is done. Nobody
 * at all is not: the session of a person whose account or sessions were just ended goes by itself.
 * One who is still signing in is waited for, since a sign-out would end their session already.
 * @param {string} uid - who asked
 * @returns {Promise<boolean>}
 */
export async function isSomebodyElse(uid) {
  const user = await omega.auth.getUser();

  return user.authenticated && user.uid !== uid;
}
