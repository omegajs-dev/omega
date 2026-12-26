/**
 * staged-session: a Firebase session a case stages where nobody signs in for real, as omega reads
 * one: who it is of, and whether Firebase has restored it yet. `stagedSession` closes over nothing,
 * so a case can send it into a window or a worker as text.
 */

/**
 * @param {object|null} user - The Firebase user it holds, null for nobody. A sign-in or a sign-out after that is
 *   the case's, on `currentUser`.
 * @param {{restoring?: boolean}} [options] - Whether Firebase still restores it: nobody until the case calls `restored()`.
 * @returns {{currentUser: object|null, authStateReady: () => Promise<void>, restored: () => void}}
 */
function stagedSession(user, { restoring = false } = {}) {
  const { promise, resolve } = Promise.withResolvers();
  const session = {
    currentUser: restoring ? null : user,
    authStateReady: () => promise,
    restored() {
      session.currentUser = user;
      resolve();
    },
  };

  if (!restoring) resolve();
  return session;
}

module.exports = { stagedSession };
