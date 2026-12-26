/**
 * The one rule for a signed-in person's name and picture, for every surface that
 * builds a `User`: the sign-in's own, then a provider's, then a default.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { User } = require('../../src/index.js');
const { resolveProfile, avatarColor } = require('../../src/profile.js');

const PICTURE = 'https://img.brand.test/ada.png';
const PROVIDER_PICTURE = 'https://img.provider.test/ada.png';

const ADA = { uid: 'fb-1', email: 'ada.lovelace@example.com' };
const NAMED = { ...ADA, displayName: 'Ada Lovelace', photoURL: PICTURE };
const PROVIDER = { providerId: 'google.com', displayName: 'Ada of Google', photoURL: PROVIDER_PICTURE };

/** The two values of an identity's profile. */
function shown(identity) {
  const { displayName, photoURL } = resolveProfile(identity);
  return { displayName, photoURL };
}

describe('profile', () => {
  // ─── What the sign-in says ───
  test('a name and a picture of their own win over a provider\'s, and nothing is drawn', () => {
    assert.deepStrictEqual(shown({ ...NAMED, providerData: [PROVIDER] }), { displayName: 'Ada Lovelace', photoURL: PICTURE });
  });

  test('a name or a picture that only a provider holds is the provider\'s', () => {
    // The password entry of the same account holds neither
    const providerData = [{ providerId: 'password', displayName: null, photoURL: null }, PROVIDER];

    assert.deepStrictEqual(shown({ ...ADA, displayName: null, photoURL: null, providerData }), { displayName: 'Ada of Google', photoURL: PROVIDER_PICTURE });
    assert.deepStrictEqual(shown({ ...NAMED, photoURL: null, providerData }), { displayName: 'Ada Lovelace', photoURL: PROVIDER_PICTURE });
    assert.deepStrictEqual(shown({ ...NAMED, displayName: null, providerData }), { displayName: 'Ada of Google', photoURL: PICTURE });
  });

  // ─── The defaults ───
  test('a sign-in with no name and no email is called User', () => {
    assert.strictEqual(resolveProfile({ uid: 'fb-1', email: null }).displayName, 'User');
  });

  test('a person with no picture has one address, on every call and after a new sign-in', () => {
    const addresses = [
      resolveProfile(ADA),
      resolveProfile(ADA),
      resolveProfile({ ...ADA, displayName: null, photoURL: null, providerData: [] }),
      new User({ auth: ADA }, ADA).profile,
    ].map(({ photoURL }) => photoURL);

    assert.strictEqual(new URL(addresses[0]).hostname, 'ui-avatars.com');
    assert.deepStrictEqual(addresses, Array(addresses.length).fill(addresses[0]));
    // On that word the drawing service picks a color of its own
    assert.strictEqual(addresses[0].includes('random'), false);
  });

  test('a name that starts with an emoji is drawn like any other', () => {
    const { displayName, photoURL } = resolveProfile({ ...ADA, displayName: '\u{1F98A} Ada' });

    assert.strictEqual(displayName, '\u{1F98A} Ada');
    assert.strictEqual(new URL(photoURL).hostname, 'ui-avatars.com');
  });

  test('two people with the same initials are drawn on their own colors', () => {
    const [uid, ...others] = Array.from({ length: 50 }, (_, n) => `person-${n}`);
    const other = others.find((one) => avatarColor(one) !== avatarColor(uid));
    assert.ok(other, 'fifty people are not all of one color');

    const pictureOf = (one) => resolveProfile({ ...ADA, uid: one }).photoURL;
    assert.notStrictEqual(pictureOf(uid), pictureOf(other));
  });

  // ─── Nobody ───
  test('with no identity, or one with no uid, there is no name and no picture', () => {
    const nobody = { displayName: null, photoURL: null };

    for (const identity of [undefined, null, {}, { email: ADA.email }]) {
      assert.deepStrictEqual(shown(identity), nobody, JSON.stringify(identity));
    }

    // A record read with no sign-in, as an API key's is
    const { displayName, photoURL } = new User({ auth: ADA }).profile;
    assert.deepStrictEqual({ displayName, photoURL }, nobody);
  });
});
