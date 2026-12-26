/**
 * profile: the name and the picture of a signed-in person, on every surface. They come
 * from the sign-in, and whoever has none of their own gets a default here. Beside them the
 * identity they are part of, which one process hands to another.
 */

// The backgrounds of a drawn picture, each light enough for its black initials
const AVATAR_COLORS = [
  'fecaca',
  'fed7aa',
  'fde68a',
  'd9f99d',
  'bbf7d0',
  '99f6e4',
  'a5f3fc',
  'bae6fd',
  'c7d2fe',
  'ddd6fe',
  'f5d0fe',
  'fbcfe8',
];

/**
 * The background of a person's drawn picture: the same one each time, everywhere.
 * @param {string} uid
 * @returns {string} one of AVATAR_COLORS
 */
function avatarColor(uid) {
  const sum = [...uid].reduce((total, character) => total + character.codePointAt(0), 0);

  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

/** The address of the picture drawn for a person: the initials of their name, on their color. */
function drawnPicture(name, uid) {
  // A letter outside the basic plane is two units, and half of one breaks the address
  const initials = name.split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0])
    .join('')
    .toUpperCase();

  return `https://ui-avatars.com/api/?name=${encodeURIComponent(initials)}&size=200&background=${avatarColor(uid)}&color=000`;
}

/**
 * The profile of a sign-in: its own name and picture, else those of a linked provider,
 * else the part of the email before the @ and a picture drawn from the initials.
 * @param {object|null} identity - { uid, email, displayName, photoURL, emailVerified, providerData }; a Firebase user satisfies it as-is
 * @returns {{ displayName: string|null, photoURL: string|null, emailVerified: boolean }} no name and no picture without a uid
 */
function resolveProfile(identity) {
  const { uid, email, emailVerified, providerData } = identity || {};
  const isVerified = emailVerified === true;

  if (!uid) {
    return { displayName: null, photoURL: null, emailVerified: isVerified };
  }

  const sources = [identity, ...(providerData || [])];
  const given = (field) => sources.find((source) => source[field])?.[field];
  const displayName = given('displayName') || email?.split('@')[0] || 'User';

  return {
    displayName,
    photoURL: given('photoURL') || drawnPicture(displayName, uid),
    emailVerified: isVerified,
  };
}

/**
 * The identity a `User` is built from: five fields of the sign-in, and no token, so it may
 * cross to another process.
 * @param {object|null} person - a Firebase user, an identity made here, or a `User`, whose name and picture are in its `profile`
 * @returns {{ uid: string|null, email: string|null, displayName: string|null, photoURL: string|null, emailVerified: boolean }|null}
 */
function identityOf(person) {
  return person ? { uid: person.uid, email: person.email, ...(person.profile || resolveProfile(person)) } : null;
}

module.exports = { resolveProfile, identityOf, AVATAR_COLORS, avatarColor };
