/**
 * saved-account: the small copy of the signed-in person each target keeps, for a start that
 * cannot read their account: who they are, which a page also draws itself from, and what
 * decides what they may use. No token, no key, no address and no agreement is in it.
 */
const User = require('./user.js');

// The name of the copy in each target's own store. The early script of a page reads it under
// that name too (identity-paint.js), written out, since its source is printed.
const SAVED_KEY = 'auth';

/**
 * What a target keeps of a person.
 * @param {User} user
 * @param {object} [options]
 * @param {boolean} [options.isRead] - false for a person whose account is not read yet, or
 *   whose read was refused: who they are is known then, and nothing of what they may use
 * @returns {{ user: object }|null} null when nobody is signed in
 */
function savedAccount(user, { isRead = true } = {}) {
  if (!user.authenticated) {
    return null;
  }

  const { uid, email, profile: { displayName, photoURL }, subscription, roles, usage } = user;

  return {
    user: {
      authenticated: true,
      uid,
      email,
      profile: { displayName, photoURL },
      ...(isRead ? { subscription, roles, usage } : {}),
    },
  };
}

/**
 * The person of a saved copy, as the stale `User` a target lands when it has nothing newer.
 * @param {{ user: object }|null|undefined} saved - what savedAccount() made, however long ago
 * @param {object|null} identity - who is signed in, as Firebase says
 * @returns {User|null} null when the copy is not of this person
 */
function restoreAccount(saved, identity) {
  const kept = saved?.user;

  if (!identity || !kept?.uid || kept.uid !== identity.uid) {
    return null;
  }

  const { uid, email, subscription, roles, usage } = kept;

  return new User({ auth: { uid, email }, subscription, roles, usage }, identity, { stale: true });
}

module.exports = { savedAccount, restoreAccount, SAVED_KEY };
