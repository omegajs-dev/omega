/**
 * The ONE home of how a signed-in person signs in, in the words of the website's `login`
 * event. An extension's page and a desktop app's main process sign in with a token, so
 * only the account's own list of providers says it.
 */

/**
 * @param {object|null} user - a Firebase user; its own `providerId` is always `firebase`
 * @returns {string|undefined} `email`, or a provider's id (`google.com`); undefined for an account that names none
 */
export function signInMethod(user) {
  const id = user?.providerData?.[0]?.providerId;

  return id === 'password' ? 'email' : id;
}
