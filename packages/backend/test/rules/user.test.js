/**
 * Test: Firestore Security Rules - User Documents
 * Tests that security rules correctly protect user data
 *
 * Rules being tested:
 * - Users can read their own document
 * - Users can create/update their own document (non-protected fields only)
 * - Users cannot read/write other users' documents
 * - Protected fields (auth, connections, roles, flags, subscription, affiliate, api, metadata, activity, usage, owns, consent, trackingConsent, attribution, verifications) cannot be written by users
 * - Neither can a key that would shadow one of User's derived members (plan, profile, ...)
 *
 * @see templates/firestore.framework.rules (compiled into dist/firestore.rules)
 */

const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');
describe('Firestore security rules for user documents', () => {
  // Test 1: User can read their own document
  // We use rules context, not http auth
  test('user-can-read-own-doc', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should succeed - reading own document
    await rules.expectSuccess(
      db.doc(`users/${uid}`).get()
    );
  });

  // Test 2: User cannot read another user's document
  test('user-cannot-read-other-doc', async () => {
    const { accounts, rules } = await emulator();
    const otherUid = accounts.admin.uid;
    const db = rules.asAccount('basic');

    // Should fail - reading another user's document
    await rules.expectFailure(
      db.doc(`users/${otherUid}`).get()
    );
  });

  // Test 3: Unauthenticated user cannot read any user document
  test('anonymous-cannot-read-user-doc', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAnonymous();

    // Should fail - unauthenticated read
    await rules.expectFailure(
      db.doc(`users/${uid}`).get()
    );
  });

  // Test 4: User can write non-protected fields to own document
  test('user-can-write-non-protected-fields', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should succeed - writing allowed fields
    await rules.expectSuccess(
      db.doc(`users/${uid}`).set({
        personal: {
          name: { first: 'Test' },
        },
        preferences: {
          theme: 'dark',
          notifications: true,
        },
      }, { merge: true })
    );
  });

  // Test 5: User cannot write 'auth' field (protected)
  test('user-cannot-write-auth-field', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should fail - auth is protected
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        auth: {
          uid: 'hacked-uid',
          email: 'hacked@example.com',
        },
      }, { merge: true })
    );
  });

  // Test 6: User cannot write 'roles' field (protected)
  test('user-cannot-write-roles-field', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should fail - roles is protected
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        roles: {
          admin: true,
        },
      }, { merge: true })
    );
  });

  // Test 7: User cannot write 'subscription' field (protected)
  test('user-cannot-write-subscription-field', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should fail - subscription is protected
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        subscription: {
          product: { id: 'premium' },
          status: 'active',
        },
      }, { merge: true })
    );
  });

  // Test 8: User cannot write 'api' field (protected - contains privateKey)
  test('user-cannot-write-api-field', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should fail - api is protected
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        api: {
          privateKey: 'stolen-key',
          clientId: 'fake-client',
        },
      }, { merge: true })
    );
  });

  // Test 9: User cannot write 'flags' field (protected - system flags)
  test('user-cannot-write-flags-field', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should fail - flags is protected
    // Use a unique value to ensure isUpdatingField triggers
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        flags: {
          hacked: true,
        },
      }, { merge: true })
    );
  });

  // Test 10: User cannot write 'usage' field (protected - tracked by server)
  test('user-cannot-write-usage-field', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should fail - usage is protected
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        usage: {
          requests: 0, // Try to reset usage
        },
      }, { merge: true })
    );
  });

  // Test 10.5: User cannot grant itself usage OVERRIDES, nor aim another
  // account's mirrored counters at a document of its own: both are limits,
  // and a client that could write either would be writing its own quota
  test('user-cannot-write-usage-overrides-or-owns', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should fail - usage.overrides rides the protected `usage` key
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        usage: {
          overrides: { requests: 999999 }, // Try to grant itself credits
        },
      }, { merge: true })
    );

    // Should fail - `owns` resolves a feature's mirror documents
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        owns: { teams: ['someone-elses-team'] },
      }, { merge: true })
    );
  });

  // Test 10.6: User cannot forge a connected PROVIDER, nor rewrite its own
  // sign-in record: `connections` is a credential store the server spends and
  // `activity` is the security trail the before-signin event writes
  test('user-cannot-write-connections-or-activity', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should fail - a planted `connections.<provider>.<identityId>` is a
    // connection the account page renders as real, and the status route
    // hands its refresh_token straight to the provider.
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        connections: {
          github: { 'forged-identity': { token: { refresh_token: 'forged-refresh-token' }, identity: { id: 'forged-identity' } } },
        },
      }, { merge: true })
    );

    // Should fail - `activity` is the sign-in/security record (IP, user
    // agent, locale) the before-signin event writes server-side; a client
    // that could write it would be editing its own audit trail.
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        activity: {
          geolocation: { ip: '0.0.0.0' },
        },
      }, { merge: true })
    );

    // Should succeed - `personal` is the user's own, and stays writable.
    await rules.expectSuccess(
      db.doc(`users/${uid}`).set({
        personal: { name: { first: 'Rules' } },
      }, { merge: true })
    );
  });

  // Test 11: User cannot write 'affiliate' field (protected)
  test('user-cannot-write-affiliate-field', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should fail - affiliate is protected
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        affiliate: {
          code: 'STOLEN',
          referrals: [],
        },
      }, { merge: true })
    );
  });

  // Test 11.5: User cannot write 'consent' field (protected - server-only)
  test('user-cannot-write-consent-field', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Should fail: consent is protected, or a user could forge their own
    // consent record. The value matches no prior state, since an earlier
    // suite may have set marketing.status to 'granted', and writing the SAME
    // value is a no-op the rules correctly allow.
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        consent: {
          marketing: { status: 'forged' },
        },
      }, { merge: true })
    );
  });

  // Test 11.6: User cannot write 'trackingConsent' (protected - server-only)
  test('user-cannot-write-tracking-consent-field', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // The banner's answer reaches the user doc through /user/signup ONLY:
    // the client SENDS the snapshot, the server is what writes it. A direct
    // client write is a user granting themselves a consent they refused
    // (or, worse, someone else's snapshot pasted over theirs).
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        trackingConsent: { analytics: true, marketing: true, region: 'forged', version: 1 },
      }, { merge: true })
    );
  });

  // Test 11.7: User cannot write 'attribution' (protected - server-only)
  test('user-cannot-write-attribution-field', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    // Same route, same reason: attribution is the campaign credit for this
    // account, and it decides who gets paid for the signup. A client that
    // could rewrite it could assign itself an affiliate's commission.
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        attribution: { affiliate: { code: 'FORGED' } },
      }, { merge: true })
    );
  });

  // Test 11.8: a key named like one of User's derived members would make
  // new User() throw on every read of the doc, so a client may not write one
  test('user-cannot-write-a-derived-user-key', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    await rules.expectFailure(db.doc(`users/${uid}`).update({ plan: 1 }));
    await rules.expectFailure(db.doc(`users/${uid}`).update({ profile: {} }));
  });

  // Test 11.9: the owner still updates their own personal fields
  test('user-can-update-own-personal-name', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAccount('basic');

    await rules.expectSuccess(db.doc(`users/${uid}`).update({ 'personal.name.first': 'Rules' }));
  });

  // Test 12: User cannot write to another user's document
  test('user-cannot-write-other-doc', async () => {
    const { accounts, rules } = await emulator();
    const otherUid = accounts['premium-active'].uid;
    const db = rules.asAccount('basic');

    // Should fail - writing to another user's document
    await rules.expectFailure(
      db.doc(`users/${otherUid}`).set({
        profile: { hacked: true },
      }, { merge: true })
    );
  });

  // Test 13: Unauthenticated user cannot write to any user document
  test('anonymous-cannot-write-user-doc', async () => {
    const { accounts, rules } = await emulator();
    const uid = accounts.basic.uid;
    const db = rules.asAnonymous();

    // Should fail - unauthenticated write
    await rules.expectFailure(
      db.doc(`users/${uid}`).set({
        profile: { displayName: 'Anonymous Hacker' },
      }, { merge: true })
    );
  });

  // Test 14: Admin can read any user's document
  test('admin-can-read-any-user-doc', async () => {
    const { accounts, rules } = await emulator();
    const basicUid = accounts.basic.uid;
    const db = rules.asAccount('admin');

    // Should succeed - admin can read any user doc
    await rules.expectSuccess(
      db.doc(`users/${basicUid}`).get()
    );
  });

  // Tests 15–18 write a DEDICATED throwaway doc, never a seeded account:
  // every suite file shares the emulator's personas, and accounts.basic's
  // keys and subscription are HTTP-auth fixtures for each file after this.
  // Test 15: Admin can create a user document
  test('admin-can-create-user-doc', async () => {
    const { rules } = await emulator();
    const db = rules.asAccount('admin');
    const newUid = '_test-new-user-by-admin';

    // Should succeed - admin can create any user doc. The _test. email
    // prefix keeps this doc blocked at the marketing validation layer
    // (never reaches SendGrid/Beehiiv) even though a raw rules-context
    // Firestore write fires no auth events anyway.
    await rules.expectSuccess(
      db.doc(`users/${newUid}`).set({
        auth: { uid: newUid, email: '_test.new-user-by-admin@example.com' },
        roles: {},
        subscription: { product: { id: 'basic' }, status: 'active' },
      })
    );
  });

  // Test 16: Admin can write any user's document
  test('admin-can-write-any-user-doc', async () => {
    const { rules } = await emulator();
    const db = rules.asAccount('admin');

    // Should succeed - admin can write any user doc
    await rules.expectSuccess(
      db.doc('users/_test-new-user-by-admin').set({
        profile: { updatedByAdmin: true },
      }, { merge: true })
    );
  });

  // Test 17: Admin can write protected fields
  test('admin-can-write-protected-fields', async () => {
    const { rules } = await emulator();
    const db = rules.asAccount('admin');

    // Should succeed - admin can write protected fields
    await rules.expectSuccess(
      db.doc('users/_test-new-user-by-admin').set({
        roles: { premium: true },
        subscription: { product: { id: 'pro' }, status: 'active' },
      }, { merge: true })
    );
  });

  // Test 18: Admin can delete a user document
  test('admin-can-delete-user-doc', async () => {
    const { rules } = await emulator();
    const db = rules.asAccount('admin');

    // Should succeed - admin can delete any user doc (the throwaway
    // created in test 15, which also cleans it up)
    await rules.expectSuccess(
      db.doc('users/_test-new-user-by-admin').delete()
    );
  });

  // The framework's users rule declares `create, update` and no delete (the
  // on-delete auth trigger owns that), so an owner delete is denied by the
  // RULE. rules/field-helpers.test.js covers both owner paths: the CREATE of
  // a users/{uid} doc writing no framework-owned key, and that denied DELETE.

  test('an-unseeded-id-throws-naming-it-and-the-known-ids', async () => {
    const { rules } = await emulator();

    assert.throws(
      () => rules.asAccount('basci'),
      (error) => error.message.startsWith('Unknown persona "basci" (personas: ') && error.message.includes(', basic, '),
      'a typo is refused the way http.as refuses one',
    );
  });
});
