/**
 * session-user: who is signed in, on every surface that holds a Firebase session. Right after
 * a start Firebase has not restored the saved session yet, and `currentUser` reads null until
 * it has, so whoever asks for the person, or signs them out, asks here.
 */

/**
 * The Firebase user, once the saved session has been restored.
 * @param {object|null} [firebaseAuth] - the caller's own Firebase Auth instance
 * @returns {Promise<object|null>} null when nobody is signed in, and at once with no Firebase
 */
async function sessionUser(firebaseAuth) {
  if (!firebaseAuth) {
    return null;
  }

  await firebaseAuth.authStateReady();

  return firebaseAuth.currentUser;
}

/**
 * Sign out whoever is signed in, somebody the restore is still to bring back included. A target
 * asks it through AccountHolder's `_signOutSession()`, which has a new sign-in wait for this.
 * @param {object|null} firebaseAuth - the target's own Firebase Auth instance
 * @param {object} target
 * @param {boolean} target.isKnown - whether the target knows by now who is signed in
 * @param {function(): Promise<void>} target.forget - forgets a sign-in that waits for the person
 * @param {function(object): Promise<void>} target.signOut - Firebase's own
 * @returns {Promise<object|null>} whom it signed out, or null when nobody was signed in
 */
async function signOutSession(firebaseAuth, { isKnown, forget, signOut }) {
  // A sign-in that waits is over with the session, and forgotten before anything else: one
  // pressed from here on is a new one. With nobody signed in it stays: the person has just
  // started it.
  const forgotten = firebaseAuth && (firebaseAuth.currentUser || !isKnown) ? forget() : null;
  const user = await sessionUser(firebaseAuth);

  if (user) {
    await signOut(firebaseAuth);
  }

  await forgotten;

  return user;
}

module.exports = { sessionUser, signOutSession };
