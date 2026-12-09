/**
 * Test: the GA4 Measurement Protocol helper's `user_data` match block
 * ([#388](https://github.com/Omega-JS-Stack/omega/issues/388), the email
 * normalization pin of [#397](https://github.com/Omega-JS-Stack/omega/issues/397),
 * and the name normalization pin of
 * [#403](https://github.com/Omega-JS-Stack/omega/issues/403)).
 *
 * `sha256_phone_number` had never been sent by any event flowing through the
 * helper: it read `personal.telephone.number`, and the account schema's field is
 * `personal.telephone.national`. A key that is silently always absent looks
 * exactly like a user with no phone, so nothing ever complained.
 *
 * The authenticated user is a REAL resolved account doc (`User` is the
 * production resolver) rather than a hand-written stand-in — which is what makes
 * the phoneless case honest: it carries the schema's own `0` default, the value
 * whose hash would hand every phoneless account one shared junk match key.
 *
 * `self.userData` IS the payload's `user_data` — `event()` passes it straight
 * into the Measurement Protocol body — so the assertions read it directly rather
 * than firing an event at Google.
 */

const crypto = require('crypto');
const Analytics = require('../../dist/omega/services/analytics.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');
const { User } = require('../../dist/omega/helpers/account.js');
const Context = require('../../dist/omega/context.js');

const UID = '_test-ga4-user-data-uid';
const EMAIL = 'buyer@example.com';
const NATIONAL = 5550102030;

// The same address as it might sit in an account doc, and the digest of its
// canonical form (`ada.lovelace@example.com`). The expected value is hard-coded
// rather than hashed here, so the pin fails if the helper's normalization ever
// drifts from the one every platform agrees on (#397).
const MESSY_EMAIL = '  Ada.Lovelace@Example.COM ';
const MESSY_EMAIL_DIGEST = 'e814ff3dc480a94c7ce9334062ec4733c75a002f4bcec0197f62ffea64059e2f';

// The same deal for the names GA4's user-data spec normalizes the same way, with
// the digests of `ada` and `lovelace` hard-coded (#403).
const MESSY_FIRST = '  Ada ';
const MESSY_FIRST_DIGEST = 'fdee430d40bd57deeac186cd9790033d0f06f909a8806e7ce6e717ab7c7d5029';
const MESSY_LAST = ' LOVELACE ';
const MESSY_LAST_DIGEST = 'fb1e7ec987523d2cb9e022cec1d6ae7c99dc46edfae4fe51254025fe4bea571f';

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

// The helper reads its user off `ctx.usage.user` — the resolved account doc the
// middleware attaches on an authenticated request.
function userDataFor(omega, settings) {
  const ctx = new Context(omega, {}, { functionName: 'analytics-user-data' });

  ctx.usage.user = new User(settings).toJSON();

  return { userData: new Analytics(ctx).userData, user: ctx.usage.user };
}

describe('analytics(): the GA4 user_data match block', () => {
  test('an-account-with-a-phone-sends-the-hashed-number', async () => {
    const { omega } = await emulator();
    const { userData } = userDataFor(omega, {
      auth: { uid: UID, email: EMAIL },
      personal: { telephone: { countryCode: 1, national: NATIONAL } },
    });

    // GA4's spec hashes the E.164 form, plus included: the same digest
    // TikTok's Events API takes.
    assert.strictEqual(userData.sha256_phone_number, sha256(`+1${NATIONAL}`), 'the phone rides as SHA256 of the E.164 number');
    assert.strictEqual(userData.sha256_email_address, sha256(EMAIL), 'the email key is untouched by the phone fix');
    assert.strictEqual(JSON.stringify(userData).includes(`${NATIONAL}`), false, 'the raw number must never appear anywhere in the payload');
  });

  test('the-schema-default-sends-no-phone-hash', async () => {
    const { omega } = await emulator();
    const { userData, user } = userDataFor(omega, { auth: { uid: UID, email: EMAIL } });

    // The premise: an account with no phone carries 0, not an absent branch.
    assert.strictEqual(user.personal.telephone.national, 0, 'the schema default is 0');

    assert.strictEqual(userData.sha256_phone_number, undefined, 'no phone on file means no match key, never a hash of 0');
    assert.strictEqual(Object.values(userData).includes(sha256('0')), false, 'the default must not be hashed under any key');
  });

  test('a-messy-email-hashes-its-canonical-form', async () => {
    const { omega } = await emulator();
    const { userData } = userDataFor(omega, { auth: { uid: UID, email: MESSY_EMAIL } });

    // Casing and padding are the account doc's business, never the match
    // key's: GA4 matches the digest of the trimmed, lowercased address, and
    // a raw hash silently misses every user whose email was stored with a
    // capital in it.
    assert.strictEqual(userData.sha256_email_address, MESSY_EMAIL_DIGEST, 'the email rides as SHA256 of the normalized address');
  });

  test('messy-names-hash-their-canonical-form', async () => {
    const { omega } = await emulator();
    const { userData } = userDataFor(omega, {
      auth: { uid: UID, email: EMAIL },
      personal: { name: { first: MESSY_FIRST, last: MESSY_LAST } },
    });

    // GA4's user-data spec normalizes a name exactly like an email (trimmed
    // and lowercased), so hashing what the account happened to store misses
    // every user whose name carries a capital or a stray space.
    assert.strictEqual(userData.address.sha256_first_name, MESSY_FIRST_DIGEST, 'the given name rides as SHA256 of its normalized form');
    assert.strictEqual(userData.address.sha256_last_name, MESSY_LAST_DIGEST, 'the family name rides as SHA256 of its normalized form');
  });

  test('an-account-with-no-name-sends-no-name-hash', async () => {
    const { omega } = await emulator();
    const { userData, user } = userDataFor(omega, { auth: { uid: UID, email: EMAIL } });

    // The schema's default is null, and a normalizer must never turn an
    // absent name into the digest of '': one junk key shared by everybody.
    assert.strictEqual(user.personal.name.first, null, 'the schema default is null');

    assert.strictEqual(userData.address.sha256_first_name, undefined, 'no name on file means no match key');
    assert.strictEqual(userData.address.sha256_last_name, undefined, 'no name on file means no match key');
  });

  // GA4 takes a whole ADDRESS block: only the names and street are hashed,
  // city, region, postal code and country ride in the clear, normalized.
  // The ACCOUNT's location wins over the request's geolocation: the platform
  // matches the person's address, not the exit node they browsed from.
  test('the-address-block-comes-off-the-account-per-ga4-spec', async () => {
    const { omega } = await emulator();
    const { userData } = userDataFor(omega, {
      auth: { uid: UID, email: EMAIL },
      personal: { location: { country: 'us', region: 'California', city: 'San Diego' } },
    });

    assert.strictEqual(userData.address.city, 'san diego', 'city: lowercased and trimmed, never hashed');
    assert.strictEqual(userData.address.region, 'california', 'region: the NAME, GA4\'s own sample shape');
    assert.strictEqual(userData.address.country, 'US', 'country: uppercase ISO 3166-1 alpha-2');
    assert.strictEqual(userData.address.postal_code, undefined, 'nothing on file means no key at all');
    assert.strictEqual(userData.address.sha256_street, undefined);
  });

  // The postal code and the street are read off the schema's own fields,
  // `personal.location.postalCode` and `personal.location.street`, which the
  // account page fills.
  test('the-postal-code-and-street-come-off-the-account-schema', async () => {
    const { omega } = await emulator();
    const { userData, user } = userDataFor(omega, {
      auth: { uid: UID, email: EMAIL },
      personal: { location: { postalCode: '94035-1234', street: ' 123 Main Street. ' } },
    });

    assert.strictEqual(user.personal.location.postalCode, '94035-1234', 'precondition: the resolver keeps the schema field');

    assert.strictEqual(userData.address.postal_code, '94035-1234', 'the postal code rides in the clear, only . and ~ removed');
    assert.strictEqual(userData.address.sha256_street, sha256('123 main street'), 'the street is hashed, its digits kept');
  });
});
