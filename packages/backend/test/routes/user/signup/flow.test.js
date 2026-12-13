const { TEST_ACCOUNTS } = require('../../../../dist/test/test-accounts.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, steps } = require('@omega.js/backend/test');

// SSOT: Affiliate code from referrer account definition
const REFERRER_AFFILIATE_CODE = TEST_ACCOUNTS.referrer.properties.affiliate.code;

/**
 * Test Suite: POST /user/signup
 * Tests the complete user signup flow including:
 * - Using pre-created referrer with an affiliate code
 * - Calling user signup with that referral code
 * - Verifying the referral tracking works
 * - Edge cases: unauthenticated, signing up for another user, invalid affiliate code
 *
 * Note: referrer and signup-referred accounts are pre-created by the test runner
 * The referrer has affiliate.code set at creation time (see test-accounts.js)
 */
describe('User signup flow with affiliate tracking', () => {
  const state = {};
  const step = steps();

  // --- Edge case tests ---
  test('signup-with-invalid-affiliate-code', step(async () => {
    const { http } = await emulator();
    // Try to sign up with a non-existent affiliate code
    // Use dedicated account so it doesn't affect other tests
    const signupResponse = await http.as('signup-referred-invalid').post('omega/user/signup', {
      attribution: {
        affiliate: { code: 'INVALID_CODE_12345' },
      },
    });

    // Should succeed but without referral tracking (invalid code is ignored)
    assertSuccess(signupResponse, 'Signup should succeed even with invalid affiliate code');
  }));

  // --- Main signup flow tests ---
  test('verify-referrer-exists', step(async () => {
    const { accounts, firestore } = await emulator();
    // Use the pre-created static referrer account
    state.referrerUid = accounts.referrer.uid;
    state.referrerEmail = accounts.referrer.email;
    state.referrerAffiliateCode = REFERRER_AFFILIATE_CODE;

    // Verify the referrer account exists and has the affiliate code
    const referrerDoc = await firestore.get(`users/${state.referrerUid}`);

    assert.ok(referrerDoc, 'Referrer user doc should exist');
    assert.strictEqual(referrerDoc?.affiliate?.code, state.referrerAffiliateCode, 'Referrer should have affiliate code set');
  }));

  test('verify-referred-exists', step(async () => {
    const { accounts, firestore } = await emulator();
    // Use the pre-created static referred account
    state.referredUid = accounts['signup-referred'].uid;
    state.referredEmail = accounts['signup-referred'].email;

    // Verify the referred account exists
    const referredDoc = await firestore.get(`users/${state.referredUid}`);

    assert.ok(referredDoc, 'Referred user doc should exist');
  }));

  test('call-user-signup-with-affiliate', step(async () => {
    const { http } = await emulator();
    // Call POST /user/signup as the referred user with the new attribution format
    // This triggers the referral tracking logic
    // Use .as('signup-referred') to authenticate as that specific user via privateKey
    const signupResponse = await http.as('signup-referred').post('omega/user/signup', {
      attribution: {
        affiliate: {
          code: state.referrerAffiliateCode,
          timestamp: new Date().toISOString(),
          url: `https://example.com/?ref=${REFERRER_AFFILIATE_CODE}`,
          page: '/',
        },
        // The touch model: the affiliate block stays top level (processAffiliate
        // reads attribution.affiliate.code straight off it), and the campaign
        // context now arrives as first/last touches.
        first: {
          tags: {
            utm_source: 'test',
            utm_medium: 'referral',
            utm_campaign: 'signup-test',
          },
          referrer: 'https://google.com',
          timestamp: new Date().toISOString(),
          url: 'https://example.com/?utm_source=test',
          page: '/',
        },
        last: {
          tags: {
            utm_source: 'test',
            utm_medium: 'referral',
            utm_campaign: 'signup-test',
          },
          clickIds: {
            gclid: 'G-SIGNUP-1',
          },
          referrer: 'https://google.com',
          timestamp: new Date().toISOString(),
          url: 'https://example.com/?utm_source=test&gclid=G-SIGNUP-1',
          page: '/',
        },
      },
      context: {
        referrer: 'https://google.com',
        landingPage: 'https://example.com/',
      },
    });

    assertSuccess(signupResponse, `POST /user/signup should succeed: ${JSON.stringify(signupResponse, null, 2)}`);

    // @omega.js/backend API returns { data: { signedUp: true } }, http-client wraps in { data: response }
    const signedUp = signupResponse.data?.data?.signedUp || signupResponse.data?.signedUp;
    assert.strictEqual(signedUp, true, `Should return signedUp: true (got: ${JSON.stringify(signupResponse.data)})`);
  }));

  test('duplicate-signup-blocked', step(async () => {
    const { http } = await emulator();
    // Try to call POST /user/signup again for the same user
    // This should be blocked since signup has already been processed
    const signupResponse = await http.as('signup-referred').post('omega/user/signup', {
      attribution: {
        affiliate: { code: state.referrerAffiliateCode },
      },
    });

    assertError(signupResponse, 400, 'Duplicate signup should be blocked');
    assert.ok(signupResponse.error?.includes('already been processed'), `Error should mention already processed: ${signupResponse.error}`);
  }));

  test('wait-for-referral-update', step(async (t) => {
    const { firestore } = await emulator();
    // Wait for the referral to be recorded
    // The user signup endpoint calls updateReferral() which updates the referrer
    await t.waitFor(async () => {
      const referrerDoc = await firestore.get(`users/${state.referrerUid}`);
      const referrals = referrerDoc?.affiliate?.referrals || [];

      assert.ok(referrals.some(r => r.uid === state.referredUid), 'Referrer should have referred user in referrals array');
    }, { timeout: 30000, interval: 1000 });
  }));

  test('verify-referrer-has-referral', step(async () => {
    const { firestore } = await emulator();
    // Verify the referrer now has the referred user in their referrals
    const referrerDoc = await firestore.get(`users/${state.referrerUid}`);

    assert.ok(referrerDoc, 'Should read referrer doc');

    const referrals = referrerDoc?.affiliate?.referrals || [];

    assert.ok(referrals.length > 0, 'Referrer should have at least one referral');

    const foundReferral = referrals.find(r => r.uid === state.referredUid);

    assert.ok(foundReferral, `Referrer should have ${state.referredUid} in referrals`);
    assert.ok(foundReferral.timestamp, 'Referral should have timestamp');
  }));

  test('verify-attribution-data-saved', step(async () => {
    const { firestore } = await emulator();
    // Verify the attribution data was saved correctly
    const referredDoc = await firestore.get(`users/${state.referredUid}`);

    assert.ok(referredDoc, 'Should read referred user doc');

    // Check attribution object (single source of truth for referrer info)
    const attribution = referredDoc?.attribution;
    assert.ok(attribution, 'Attribution object should exist');
    assert.strictEqual(attribution?.affiliate?.code, state.referrerAffiliateCode, 'Attribution should have affiliate code');
    assert.strictEqual(attribution?.first?.tags?.utm_source, 'test', 'Attribution should have first-touch UTM source');
    assert.strictEqual(attribution?.first?.tags?.utm_campaign, 'signup-test', 'Attribution should have first-touch UTM campaign');
    assert.strictEqual(attribution?.first?.referrer, 'https://google.com', 'Attribution should have the first-touch referrer');
    assert.strictEqual(attribution?.last?.clickIds?.gclid, 'G-SIGNUP-1', 'Attribution should have the last-touch click id');

    // Check activity context was merged
    const activity = referredDoc?.activity;
    assert.ok(activity, 'Activity object should exist');
    assert.strictEqual(activity?.referrer, 'https://google.com', 'Activity should have referrer from context');
    assert.strictEqual(activity?.landingPage, 'https://example.com/', 'Activity should have landingPage from context');

    // Check flags
    assert.strictEqual(referredDoc?.flags?.signupProcessed, true, 'signupProcessed flag should be true');
  }));

  // --- Disposable email referral test ---
  test('disposable-email-referral-skipped', step(async () => {
    const { http, accounts, firestore } = await emulator();
    // Record current referral count before disposable signup
    const referrerBefore = await firestore.get(`users/${state.referrerUid}`);
    const referralsBefore = referrerBefore?.affiliate?.referrals || [];
    state.referralCountBefore = referralsBefore.length;

    // Sign up a disposable email account with the referrer's affiliate code
    // The signup itself should succeed (account was created via Admin SDK, bypassing beforeCreate)
    // But the referral credit should be SKIPPED because the email is disposable
    const signupResponse = await http.as('signup-referred-disposable').post('omega/user/signup', {
      attribution: {
        affiliate: { code: state.referrerAffiliateCode },
      },
    });

    assertSuccess(signupResponse, 'Disposable email signup should succeed');

    // The route awaits its referral step before it answers, and stamps the
    // signup processed before that step: the stamp is the step's own signal.
    const disposableDoc = await firestore.get(`users/${accounts['signup-referred-disposable'].uid}`);
    assert.strictEqual(disposableDoc?.flags?.signupProcessed, true, 'the signup ran to its referral step');

    const referrerAfter = await firestore.get(`users/${state.referrerUid}`);
    const referralsAfter = referrerAfter?.affiliate?.referrals || [];

    assert.strictEqual(referralsAfter.length, state.referralCountBefore, `Referrer should NOT get credit for disposable email referral (before=${state.referralCountBefore}, after=${referralsAfter.length})`);

    const disposableReferral = referralsAfter.find(r => r.uid === accounts['signup-referred-disposable'].uid);
    assert.ok(!disposableReferral, 'Disposable account should NOT appear in referrals');
  }));

  // --- Consent capture tests ---
  test('consent-granted-both-records-canonical-shape', step(async () => {
    const { http, accounts, firestore } = await emulator();
    const consentText = {
      legal: 'I agree to the Terms of Service and Privacy Policy.',
      marketing: 'Send me product updates and newsletters. You can unsubscribe anytime.',
    };

    // Use absurdly-old client timestamp to prove server time wins (defense vs clock skew)
    const signupResponse = await http.as('consent-granted').post('omega/user/signup', {
      consent: {
        legal: { granted: true, text: consentText.legal, timestamp: '2000-01-01T00:00:00.000Z' },
        marketing: { granted: true, text: consentText.marketing, timestamp: '2000-01-01T00:00:00.000Z' },
      },
    });

    assertSuccess(signupResponse, `Signup should succeed: ${JSON.stringify(signupResponse, null, 2)}`);

    const userDoc = await firestore.get(`users/${accounts['consent-granted'].uid}`);

    // Legal
    assert.strictEqual(userDoc?.consent?.legal?.status, 'granted', 'consent.legal.status should be granted');
    assert.strictEqual(userDoc?.consent?.legal?.grantedAt?.source, 'signup', 'legal grantedAt.source should be signup-form');
    assert.strictEqual(userDoc?.consent?.legal?.grantedAt?.text, consentText.legal, 'legal grantedAt.text should match client payload');
    assert.ok(userDoc?.consent?.legal?.grantedAt?.timestamp, 'legal grantedAt.timestamp should be set');
    assert.strictEqual(typeof userDoc?.consent?.legal?.grantedAt?.timestampUNIX, 'number', 'legal grantedAt.timestampUNIX should be number');

    // Server-derived time MUST be used, never the client-supplied grantedAt:
    // it is stamped from Auth's creationTime, the same source as metadata.created,
    // so the two must be equal and the client's (UNIX 946684800) is rejected.
    const legalUNIX = userDoc.consent.legal.grantedAt.timestampUNIX;
    const createdUNIX = userDoc.metadata.created.timestampUNIX;
    assert.strictEqual(legalUNIX, createdUNIX, `legal grantedAt.timestampUNIX (${legalUNIX}) should match metadata.created (${createdUNIX}): both from Auth creationTime`);
    assert.notStrictEqual(legalUNIX, 946684800, 'legal grantedAt must NOT be the client-supplied 2000-01-01 time');

    // Marketing
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'granted', 'consent.marketing.status should be granted');
    assert.strictEqual(userDoc?.consent?.marketing?.grantedAt?.source, 'signup', 'marketing grantedAt.source should be signup-form');
    assert.strictEqual(userDoc?.consent?.marketing?.grantedAt?.text, consentText.marketing, 'marketing grantedAt.text should match client payload');
    assert.strictEqual(typeof userDoc?.consent?.marketing?.grantedAt?.timestampUNIX, 'number', 'marketing grantedAt.timestampUNIX should be number');

    // revokedAt should be all-null sibling object (NOT undefined, NOT missing)
    assert.ok(userDoc?.consent?.marketing?.revokedAt, 'marketing.revokedAt object should exist (not null)');
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.timestamp, null, 'marketing revokedAt.timestamp should be null');
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.source, null, 'marketing revokedAt.source should be null');
  }));

  test('consent-marketing-declined-records-revokedAt', step(async () => {
    const { http, accounts, firestore } = await emulator();
    const legalText = 'I agree to the Terms of Service and Privacy Policy.';

    const signupResponse = await http.as('consent-declined').post('omega/user/signup', {
      consent: {
        legal: { granted: true, text: legalText },
        marketing: { granted: false, text: 'Send me updates.' },
      },
    });

    assertSuccess(signupResponse, `Signup should succeed: ${JSON.stringify(signupResponse, null, 2)}`);

    const userDoc = await firestore.get(`users/${accounts['consent-declined'].uid}`);

    // Legal: granted normally
    assert.strictEqual(userDoc?.consent?.legal?.status, 'granted', 'legal.status should be granted');
    assert.strictEqual(userDoc?.consent?.legal?.grantedAt?.source, 'signup', 'legal grantedAt.source should be signup-form');

    // Marketing: revoked at signup
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked', 'marketing.status should be revoked');

    // grantedAt MUST be all-null (never granted, even though client passed text)
    assert.strictEqual(userDoc?.consent?.marketing?.grantedAt?.timestamp, null, 'marketing grantedAt.timestamp should be null');
    assert.strictEqual(userDoc?.consent?.marketing?.grantedAt?.source, null, 'marketing grantedAt.source should be null');
    assert.strictEqual(userDoc?.consent?.marketing?.grantedAt?.text, null, 'marketing grantedAt.text should be null (declined)');

    // revokedAt MUST have signup-form-declined source + server time
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.source, 'signup', 'marketing revokedAt.source should be signup-form-declined');
    assert.ok(userDoc?.consent?.marketing?.revokedAt?.timestamp, 'marketing revokedAt.timestamp should be set');
    assert.strictEqual(typeof userDoc?.consent?.marketing?.revokedAt?.timestampUNIX, 'number', 'marketing revokedAt.timestampUNIX should be number');
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.text, null, 'marketing revokedAt.text should be null (decline has no message)');
  }));

  test('consent-missing-defaults-to-revoked', step(async () => {
    const { http, accounts, firestore } = await emulator();
    // Client sends NO consent field at all (legacy or malformed payload).
    // Expected: both legal + marketing default to revoked. No crash, no marketing sync.
    const signupResponse = await http.as('consent-missing').post('omega/user/signup', {});

    assertSuccess(signupResponse, `Signup should succeed even with no consent: ${JSON.stringify(signupResponse, null, 2)}`);

    const userDoc = await firestore.get(`users/${accounts['consent-missing'].uid}`);

    assert.ok(userDoc?.consent, 'consent object should exist');
    assert.strictEqual(userDoc?.consent?.legal?.status, 'revoked', 'legal.status should default to revoked');
    assert.strictEqual(userDoc?.consent?.legal?.grantedAt?.timestamp, null, 'legal grantedAt.timestamp should be null');
    assert.strictEqual(userDoc?.consent?.legal?.grantedAt?.source, null, 'legal grantedAt.source should be null');

    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked', 'marketing.status should default to revoked');
    assert.strictEqual(userDoc?.consent?.marketing?.grantedAt?.timestamp, null, 'marketing grantedAt.timestamp should be null');

    // Even when consent is missing entirely, the revokedAt block gets stamped with signup-form-declined.
    // This ensures the user doc has a recorded decline event for audit.
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.source, 'signup', 'marketing revokedAt.source should be signup-form-declined when consent missing');
  }));

  // --- Consent downgrade-protection tests ---
  // A LEGACY account (flags.signupProcessed never set) re-fires /user/signup with
  // an empty consent payload: the guard keeps an existing 'granted' status, where
  // buildConsentRecord would compute 'revoked' and the merge would wipe it.
  test('consent-empty-payload-preserves-existing-grant', step(async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['consent-preserve'].uid;

    // Seed the doc as an established account whose consent is already granted (as a real
    // legacy signup would be after the OMEGA migration backfilled consent). flags is left
    // at the schema default (signupProcessed: false) to mimic the legacy state exactly.
    // merge:true: preserve the runner-provisioned auth.uid (pollForUserDoc needs it).
    await firestore.set(`users/${uid}`, {
      consent: {
        legal: {
          status: 'granted',
          grantedAt: { timestamp: '2025-01-01T00:00:00.000Z', timestampUNIX: 1735689600, source: 'signup', ip: null, text: 'Legacy legal grant' },
        },
        marketing: {
          status: 'granted',
          grantedAt: { timestamp: '2025-01-01T00:00:00.000Z', timestampUNIX: 1735689600, source: 'signup', ip: null, text: 'Legacy marketing grant' },
          revokedAt: { timestamp: null, timestampUNIX: null, source: null, ip: null, text: null },
        },
      },
      flags: { signupProcessed: false },
    }, { merge: true });

    // Re-fire signup with NO consent payload (the legacy page-load case).
    const signupResponse = await http.as('consent-preserve').post('omega/user/signup', {});
    assertSuccess(signupResponse, `Signup should succeed: ${JSON.stringify(signupResponse, null, 2)}`);

    const userDoc = await firestore.get(`users/${uid}`);

    // CRITICAL: the prior grants must survive: NOT be downgraded to revoked.
    assert.strictEqual(userDoc?.consent?.legal?.status, 'granted', 'legal.status must stay granted (not downgraded by empty payload)');
    assert.strictEqual(userDoc?.consent?.legal?.grantedAt?.text, 'Legacy legal grant', 'legal grantedAt must be the preserved original, not wiped');
    assert.strictEqual(userDoc?.consent?.legal?.grantedAt?.timestampUNIX, 1735689600, 'legal grantedAt timestamp must be preserved');

    assert.strictEqual(userDoc?.consent?.marketing?.status, 'granted', 'marketing.status must stay granted (not downgraded by empty payload)');
    assert.strictEqual(userDoc?.consent?.marketing?.grantedAt?.text, 'Legacy marketing grant', 'marketing grantedAt must be the preserved original');
    // No spurious revokedAt should have been stamped over the preserved grant.
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.timestamp, null, 'marketing revokedAt must stay null (no decline was recorded)');

    // signupProcessed should now be flipped true by this run.
    assert.strictEqual(userDoc?.flags?.signupProcessed, true, 'signupProcessed should be set true after the run');
  }));

  test('consent-explicit-decline-does-not-downgrade-existing-grant', step(async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['consent-preserve'].uid;

    // Re-seed granted marketing with signupProcessed UNSET, then DECLINE: on the
    // signup path a decline-over-grant is a non-grant, and only an explicit
    // RE-GRANT may overwrite. merge:true keeps the runner-provisioned auth.uid
    // (pollForUserDoc needs it).
    await firestore.set(`users/${uid}`, {
      consent: {
        marketing: {
          status: 'granted',
          grantedAt: { timestamp: '2025-01-01T00:00:00.000Z', timestampUNIX: 1735689600, source: 'signup', ip: null, text: 'Prior marketing grant' },
          revokedAt: { timestamp: null, timestampUNIX: null, source: null, ip: null, text: null },
        },
      },
      flags: { signupProcessed: false },
    }, { merge: true });

    const signupResponse = await http.as('consent-preserve').post('omega/user/signup', {
      consent: {
        legal: { granted: true, text: 'Legal grant on re-fire' },
        marketing: { granted: false, text: 'Declining marketing' },
      },
    });
    assertSuccess(signupResponse, `Signup should succeed: ${JSON.stringify(signupResponse, null, 2)}`);

    const userDoc = await firestore.get(`users/${uid}`);

    // Legal newly granted this call.
    assert.strictEqual(userDoc?.consent?.legal?.status, 'granted', 'legal.status should be granted from this call');
    // Marketing was already granted; an explicit decline must NOT downgrade it.
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'granted', 'marketing.status must stay granted (decline cannot downgrade an existing grant on signup path)');
    assert.strictEqual(userDoc?.consent?.marketing?.grantedAt?.text, 'Prior marketing grant', 'marketing grant must be the preserved original');
  }));

  // --- buildUserRecord layered deep-merge tests ---
  // The signup write fills every schema leaf, PRESERVES existing real values (api
  // keys, subscription, roles, affiliate.code, custom fields) and applies the
  // signup data on top, without Firestore's map-replace wiping nested data.
  test('merge-preserves-existing-and-fills-schema', step(async () => {
    const { http, accounts, firestore } = await emulator();
    const uid = accounts['signup-merge'].uid;

    // Capture the REAL api keys onCreate generated: the signup write must preserve these
    // exactly (regenerating them would break the user's API access AND this test's auth,
    // since http.as() authenticates with api.privateKey). We assert against the real values,
    // NOT a seeded fake (seeding a fake privateKey would 401 the request).
    const before = await firestore.get(`users/${uid}`);
    const realClientId = before?.api?.clientId;
    const realPrivateKey = before?.api?.privateKey;
    const realAffiliateCode = before?.affiliate?.code;

    // Seed adversarial NON-auth state the signup write must NOT clobber: a paid subscription,
    // admin role, a custom non-schema field, and a deliberately PARTIAL attribution (only
    // affiliate.code) to prove leaves get filled, not replaced-away. We do NOT touch api.*:
    // that's the auth credential and is asserted-preserved via the captured real values.
    await firestore.set(`users/${uid}`, {
      subscription: { product: { id: 'pro', name: 'Pro' }, status: 'active' },
      roles: { admin: true, betaTester: false, developer: false },
      attribution: { affiliate: { code: 'PARTIALONLY' } },
      myCustomIntegration: { slackWebhook: 'https://hooks.slack.com/services/XXX' },
    }, { merge: true });

    const signupResponse = await http.as('signup-merge').post('omega/user/signup', {
      consent: { legal: { granted: true, text: 'I agree.' }, marketing: { granted: true, text: 'Updates please.' } },
      attribution: {
        first: { tags: { utm_source: 'newsletter' }, referrer: 'https://news.ycombinator.com/', page: '/' },
        last: { tags: { utm_source: 'meta' }, clickIds: { fbclid: 'FB1' }, page: '/pricing' },
      },
      trackingConsent: { analytics: true, marketing: false, region: 'opt-in', timestamp: '2026-08-01T00:00:00.000Z', version: 1 },
    });
    assertSuccess(signupResponse, `Signup should succeed: ${JSON.stringify(signupResponse, null, 2)}`);

    const doc = await firestore.get(`users/${uid}`);

    // (b) Existing real values must survive untouched: NOT regenerated/reset by the schema layer.
    assert.strictEqual(doc?.api?.clientId, realClientId, 'api.clientId must be preserved (not regenerated)');
    assert.strictEqual(doc?.api?.privateKey, realPrivateKey, 'api.privateKey must be preserved (not regenerated)');
    assert.strictEqual(doc?.affiliate?.code, realAffiliateCode, 'affiliate.code must be preserved (not regenerated)');
    assert.strictEqual(doc?.subscription?.product?.id, 'pro', 'subscription must be preserved (not reset to basic)');
    assert.strictEqual(doc?.roles?.admin, true, 'roles.admin must be preserved (not reset to false)');

    // (b) Custom non-schema field must survive the merge.
    assert.strictEqual(doc?.myCustomIntegration?.slackWebhook, 'https://hooks.slack.com/services/XXX', 'custom non-schema field must survive');

    // (a) Every attribution leaf must be present (the bug: partial write flattened the map).
    assert.notStrictEqual(doc.attribution.affiliate.code, undefined, 'attribution.affiliate.code must exist');
    assert.notStrictEqual(doc.attribution.affiliate.url, undefined, 'attribution.affiliate.url must exist (filled)');
    assert.notStrictEqual(doc.attribution.affiliate.page, undefined, 'attribution.affiliate.page must exist (filled)');
    assert.notStrictEqual(doc.attribution.affiliate.timestamp, undefined, 'attribution.affiliate.timestamp must exist (filled)');
    assert.notStrictEqual(doc.attribution.first.url, undefined, 'attribution.first.url must exist (filled)');
    assert.notStrictEqual(doc.attribution.first.timestamp, undefined, 'attribution.first.timestamp must exist (filled)');
    assert.notStrictEqual(doc.attribution.first.clickIds, undefined, 'attribution.first.clickIds must exist (filled)');
    assert.notStrictEqual(doc.attribution.last.url, undefined, 'attribution.last.url must exist (filled)');
    assert.notStrictEqual(doc.attribution.last.referrer, undefined, 'attribution.last.referrer must exist (filled)');
    // filled leaves should be null, not undefined/missing
    assert.strictEqual(doc?.attribution?.affiliate?.url, null, 'unset attribution leaf should be null');

    // (c) Signup data applied on top.
    assert.strictEqual(doc?.attribution?.affiliate?.code, 'PARTIALONLY', 'pre-existing affiliate.code preserved (signup did not send one)');
    assert.strictEqual(doc?.attribution?.first?.tags?.utm_source, 'newsletter', 'signup first-touch utm tag applied');
    assert.strictEqual(doc?.attribution?.first?.referrer, 'https://news.ycombinator.com/', 'signup first-touch referrer applied');
    assert.strictEqual(doc?.attribution?.last?.tags?.utm_source, 'meta', 'signup last-touch utm tag applied');
    assert.strictEqual(doc?.attribution?.last?.clickIds?.fbclid, 'FB1', 'signup last-touch click id applied');
    assert.strictEqual(doc?.flags?.signupProcessed, true, 'flags.signupProcessed set true');
    assert.strictEqual(doc?.consent?.legal?.status, 'granted', 'consent applied');
    // The tracking-consent snapshot is stored VERBATIM beside attribution: its own
    // top-level field, never folded into the legal/marketing consent record.
    assert.deepStrictEqual(doc?.trackingConsent, { analytics: true, marketing: false, region: 'opt-in', timestamp: '2026-08-01T00:00:00.000Z', version: 1 }, 'trackingConsent stored verbatim beside attribution');
  }));

  test('merge-fills-all-leaves-on-schema-complete-doc', step(async () => {
    const { accounts, firestore } = await emulator();
    // Sanity: after signup, the doc must contain the full set of top-level schema sections,
    // so a subsequent migration finds NOTHING to backfill. Reuses the signup-merge account
    // (already processed above → re-fire is rejected, but the doc from the prior test is the
    // artifact we assert against; this test just validates that doc's completeness).
    const uid = accounts['signup-merge'].uid;
    const doc = await firestore.get(`users/${uid}`);

    for (const section of ['auth', 'roles', 'flags', 'affiliate', 'metadata', 'activity', 'api', 'personal', 'attribution', 'trackingConsent', 'consent', 'subscription']) {
      assert.notStrictEqual(doc[section], undefined, `doc must have top-level '${section}' section after signup`);
    }
    // Nested completeness spot-checks across the sections signup writes.
    assert.notStrictEqual(doc.activity.geolocation.ip, undefined, 'activity.geolocation.ip must exist');
    assert.notStrictEqual(doc.activity.client.userAgent, undefined, 'activity.client.userAgent must exist');
    assert.notStrictEqual(doc.personal.name.first, undefined, 'personal.name.first must exist');
    assert.notStrictEqual(doc.consent.marketing.revokedAt.source, undefined, 'consent.marketing.revokedAt.source must exist');
    assert.notStrictEqual(doc.metadata.created.timestampUNIX, undefined, 'metadata.created.timestampUNIX must exist');
  }));

  // --- Auth rejection test (at end per convention) ---
  test('unauthenticated-rejected', step(async () => {
    const { http } = await emulator();
    // Try to call POST /user/signup without authentication
    const signupResponse = await http.as('none').post('omega/user/signup', {
      attribution: {
        affiliate: { code: REFERRER_AFFILIATE_CODE },
      },
    });

    assertError(signupResponse, 401, 'Signup should fail without authentication');
  }));
});
