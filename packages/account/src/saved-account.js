/**
 * saved-account: the copy of the signed-in person each target keeps, for the moments before
 * their account has been read and for a start that cannot read it. It holds their whole
 * record, its secrets aside, beside who they are, from which a page also draws itself.
 */
const { isPlainObject } = require('@omega.js/config/merge');
const USER_SCHEMA = require('./schema.js');
const User = require('./user.js');

// The name of the copy in each target's own store. The early script of a page reads it under
// that name too (identity-paint.js), written out, since its source is printed.
const SAVED_KEY = 'auth';

/**
 * A copy of a person's record in which each secret that is there is null. `$secret` in the
 * schema names them, and nothing else does.
 * @param {object} document - the record, as stored or as a `User` holds it
 * @returns {object}
 */
function withoutSecrets(document) {
  return hideSecrets(document, USER_SCHEMA, []);
}

/** One value of a record, copied. `names` are the secrets of the parts it lies in. */
function hideSecrets(value, schema, names) {
  if (Array.isArray(value)) {
    return value.map((item) => hideSecrets(item, null, names));
  }

  if (!isPlainObject(value)) {
    return value;
  }

  const secrets = [...names, ...(schema?.$secret ?? [])];

  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    // A part the schema does not know, a brand's own field say, lies in its parent's secrets alone
    secrets.includes(key) ? null : hideSecrets(item, schema?.[key] ?? schema?.$template, secrets),
  ]));
}

/**
 * What a target keeps of a person.
 * @param {User} user
 * @param {object} [options]
 * @param {boolean} [options.isRead] - false for a person whose account is not read yet, or
 *   whose read was refused: who they are is known then, and nothing of their record
 * @returns {{ user: object }|null} null when nobody is signed in
 */
function savedAccount(user, { isRead = true } = {}) {
  if (!user.authenticated) {
    return null;
  }

  const { uid, email, profile: { displayName, photoURL } } = user;

  return {
    user: {
      authenticated: true,
      uid,
      email,
      profile: { displayName, photoURL },
      ...(isRead ? withoutSecrets(user.toJSON()) : {}),
    },
  };
}

/**
 * Whether a copy holds the person's record, and not only who they are. Its `auth` part says
 * so: every record has one, and a smaller copy of another omega has none.
 * @param {{ user: object }|null|undefined} saved
 * @returns {boolean}
 */
function holdsRecord(saved) {
  return isPlainObject(saved?.user?.auth);
}

/**
 * The person of a saved copy, as the stale `User` a target holds when it has nothing newer.
 * @param {{ user: object }|null|undefined} saved - what savedAccount() made, however long ago
 * @param {object|null} identity - who is signed in, as Firebase says
 * @returns {User|null} null when the copy is not of this person
 */
function restoreAccount(saved, identity) {
  if (!identity || !saved?.user?.uid || saved.user.uid !== identity.uid) {
    return null;
  }

  // What stands beside the record a `User` works out by itself
  const { authenticated, uid, email, profile, ...record } = saved.user;

  return new User(record, identity, { stale: true });
}

module.exports = { withoutSecrets, savedAccount, holdsRecord, restoreAccount, SAVED_KEY };
