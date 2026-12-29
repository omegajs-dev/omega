/**
 * Test: POST /marketing/email-preferences
 *
 * Two modes:
 * - Anonymous HMAC: from email-footer unsubscribe link. Requires email + asmId + sig.
 *   Hits SendGrid ASM and mirrors to the user doc if the email maps to a user.
 * - Authenticated: from account-page toggle. Requires only `action`. Writes
 *   consent.marketing to the user doc with source='account', then both providers.
 *
 * Set TEST_EXTENDED_MODE=true to hit real SendGrid + Beehiiv. Otherwise provider calls
 * are skipped but user-doc mutations still happen.
 */
const crypto = require('crypto');
const assert = require('node:assert/strict');
const { describe, test, before, emulator, assertSuccess, assertError, ownEnv, CASE_TIMEOUT, SUITE_TIMEOUT } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const { providerModule } = require('../../../dist/omega/libraries/email/providers/index.js');
const { User } = require('../../../dist/omega/helpers/account.js');
const { buildUnsubscribeUrl } = require('../../../dist/omega/libraries/email/prepare.js');
const { callHandler } = require('../../lib/_route-harness.js');
const { omegaOn } = require('../../lib/_staged-omega.js');
const { productionEnv } = require('../../lib/_signal-env.js');

const handler = loadHandler(require.resolve('../../../dist/omega/routes/marketing/email-preferences/post.js'));

const TEST_ASM_ID = '24077';

// The seeded persona every authenticated case writes consent to: never `basic`
const OWN = 'journey-email-preferences';

function generateSig(email) {
  return crypto.createHmac('sha256', process.env.UNSUBSCRIBE_HMAC_KEY).update(email.toLowerCase()).digest('hex');
}

describe('Marketing email-preferences (anonymous HMAC + authenticated)', () => {
  // An address of the brand's own domain, since a live run writes it to both providers
  let testEmail;
  before(async () => { testEmail = `_test-email-preferences@${(await emulator()).config.domain}`; });

  // ─── Anonymous HMAC flow ───
  test('anon-unsubscribe-valid-sig-succeeds', async () => {
    const { http } = await emulator();
    const sig = generateSig(testEmail);
    const response = await http.post('omega/marketing/email-preferences', {
      email: testEmail,
      asmId: TEST_ASM_ID,
      action: 'unsubscribe',
      sig,
    });
    assertSuccess(response, 'Unsubscribe with valid sig should succeed');
    assert.strictEqual(response.data.success, true, 'success should be true');
  });

  test('anon-subscribe-valid-sig-succeeds', async () => {
    const { http } = await emulator();
    const sig = generateSig(testEmail);
    const response = await http.post('omega/marketing/email-preferences', {
      email: testEmail,
      asmId: TEST_ASM_ID,
      action: 'subscribe',
      sig,
    });
    assertSuccess(response, 'Subscribe with valid sig should succeed');
    assert.strictEqual(response.data.success, true, 'success should be true');
  });

  test('anon-resubscribe-rejected', async () => {
    const { http } = await emulator();
    // The 'resubscribe' action is refused: the action is 'subscribe'
    const sig = generateSig(testEmail);
    const response = await http.post('omega/marketing/email-preferences', {
      email: testEmail,
      asmId: TEST_ASM_ID,
      action: 'resubscribe',
      sig,
    });
    assertError(response, 400, 'Old "resubscribe" action should be rejected');
  });

  test('anon-invalid-sig-rejected', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/marketing/email-preferences', {
      email: testEmail,
      asmId: TEST_ASM_ID,
      action: 'unsubscribe',
      sig: 'invalid-signature-value',
    });
    assertError(response, 403, 'Invalid sig should return 403');
  });

  test('anon-link-is-checked-with-the-key-the-instance-signed-it-with', async () => {
    const { omega } = await emulator();
    const env = ownEnv({ UNSUBSCRIBE_HMAC_KEY: 'own-signing-key' });
    const link = new URL(buildUnsubscribeUrl({ email: testEmail, groupId: TEST_ASM_ID, template: 'order', websiteUrl: 'https://brand.test', env }));
    const data = { email: testEmail, asmId: TEST_ASM_ID, action: 'unsubscribe', sig: link.searchParams.get('sig') };
    const open = (on) => callHandler({ omega: on, handler, functionName: 'marketing-email-preferences', user: new User({}), data });

    const own = await open(omegaOn(omega, env));
    const other = await open(omega);

    assert.strictEqual(own.code, 200, `the instance that signed the link accepts it, got ${own.code}: ${JSON.stringify(own.body)}`);
    assert.strictEqual(other.code, 403, 'one that holds another key refuses it');
  });

  test('anon-suppression-carries-the-sendgrid-key-of-the-instance', async (t) => {
    const { omega } = await emulator();
    const own = omegaOn(omega, productionEnv({ SENDGRID_API_KEY: 'own-sendgrid-key' }));
    const carried = [];

    // SendGrid refuses, so the route stops there and asks no other provider
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      carried.push(new Headers(init.headers).get('authorization'));
      return new Response('{}', { status: 400 });
    });

    for (const action of ['unsubscribe', 'subscribe']) {
      const data = { email: testEmail, asmId: TEST_ASM_ID, action, sig: generateSig(testEmail) };
      const response = await callHandler({ omega: own, handler, functionName: 'marketing-email-preferences', user: new User({}), data });

      assert.strictEqual(response.code, 500, `${action} reports the refusal, got ${response.code}: ${JSON.stringify(response.body)}`);
    }

    assert.strictEqual(carried.length, 2, 'each action asked SendGrid once');
    assert.strictEqual(carried.every((value) => value === 'Bearer own-sendgrid-key'), true, 'each with the key of the instance that was asked');
  });

  test('anon-missing-email-rejected', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/marketing/email-preferences', {
      asmId: TEST_ASM_ID,
      action: 'unsubscribe',
      sig: 'anything',
    });
    assertError(response, 400, 'Missing email should return 400');
  });

  test('anon-invalid-email-rejected', async () => {
    const { http } = await emulator();
    const sig = generateSig('not-an-email');
    const response = await http.post('omega/marketing/email-preferences', {
      email: 'not-an-email',
      asmId: TEST_ASM_ID,
      action: 'unsubscribe',
      sig,
    });
    assertError(response, 400, 'Invalid email format should return 400');
  });

  test('anon-missing-asmid-rejected', async () => {
    const { http } = await emulator();
    const sig = generateSig(testEmail);
    const response = await http.post('omega/marketing/email-preferences', {
      email: testEmail,
      action: 'unsubscribe',
      sig,
    });
    assertError(response, 400, 'Missing asmId should return 400');
  });

  test('anon-invalid-action-rejected', async () => {
    const { http } = await emulator();
    const sig = generateSig(testEmail);
    const response = await http.post('omega/marketing/email-preferences', {
      email: testEmail,
      asmId: TEST_ASM_ID,
      action: 'delete',
      sig,
    });
    assertError(response, 400, 'Invalid action should return 400');
  });

  test('anon-wrong-email-sig-rejected', async () => {
    const { http } = await emulator();
    // sig generated for a different email: must not validate against testEmail
    const sig = generateSig('someone-else@gmail.com');
    const response = await http.post('omega/marketing/email-preferences', {
      email: testEmail,
      asmId: TEST_ASM_ID,
      action: 'unsubscribe',
      sig,
    });
    assertError(response, 403, 'Sig for different email should return 403');
  });

  // ─── Authenticated mode ───
  test('auth-unsubscribe-writes-consent-and-records-source-account', async () => {
    const { accounts, firestore } = await emulator();
    const http = (await emulator()).http.as(OWN);
    const uid = accounts[OWN].uid;

    const beforeMs = Date.now();
    const response = await http.post('omega/marketing/email-preferences', {
      action: 'unsubscribe',
    });
    const afterMs = Date.now();

    assertSuccess(response, `Authenticated unsubscribe should succeed: ${JSON.stringify(response, null, 2)}`);
    assert.strictEqual(response.data.success, true, 'success should be true');
    assert.strictEqual(response.data.action, 'unsubscribe', 'action echoed in response');

    const userDoc = await firestore.get(`users/${uid}`);

    assert.strictEqual(userDoc?.consent?.marketing?.status, 'revoked', 'consent.marketing.status should be revoked');
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.source, 'account', 'revokedAt.source should be account');
    assert.ok(userDoc?.consent?.marketing?.revokedAt?.timestamp, 'revokedAt.timestamp should be set');
    assert.strictEqual(typeof userDoc?.consent?.marketing?.revokedAt?.timestampUNIX, 'number', 'revokedAt.timestampUNIX should be number');

    // Server time used (defense against clock manipulation).
    // Server uses Math.round, so the stamped value can be 1 second past Math.floor(afterMs/1000)
    // when the request takes >500ms. Use Math.round on the upper bound + a small fudge.
    const revokedUNIX = userDoc.consent.marketing.revokedAt.timestampUNIX;
    const beforeUNIX = Math.floor(beforeMs / 1000);
    const afterUNIX = Math.round(afterMs / 1000) + 1;
    assert.ok(revokedUNIX >= beforeUNIX && revokedUNIX <= afterUNIX, `revokedAt.timestampUNIX (${revokedUNIX}) should be server time, between ${beforeUNIX} and ${afterUNIX}`);
  });

  test('auth-subscribe-after-unsubscribe-flips-status-keeps-prior-revokedAt', async () => {
    const { accounts, firestore } = await emulator();
    const http = (await emulator()).http.as(OWN);
    const uid = accounts[OWN].uid;

    // Capture revokedAt from the previous test
    const beforeDoc = await firestore.get(`users/${uid}`);
    const priorRevokedAt = beforeDoc?.consent?.marketing?.revokedAt;
    assert.ok(priorRevokedAt?.timestamp, 'Prior test should have left a revokedAt timestamp');

    const response = await http.post('omega/marketing/email-preferences', {
      action: 'subscribe',
    });

    assertSuccess(response, `Authenticated subscribe should succeed: ${JSON.stringify(response, null, 2)}`);

    const userDoc = await firestore.get(`users/${uid}`);

    // status flips
    assert.strictEqual(userDoc?.consent?.marketing?.status, 'granted', 'status should flip to granted');

    // grantedAt populated with new server time + source=account
    assert.strictEqual(userDoc?.consent?.marketing?.grantedAt?.source, 'account', 'grantedAt.source should be account');
    assert.ok(userDoc?.consent?.marketing?.grantedAt?.timestamp, 'grantedAt.timestamp should be set');

    // revokedAt UNTOUCHED: still reflects the most recent revoke
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.timestamp, priorRevokedAt.timestamp, 'revokedAt.timestamp should be preserved from prior revoke');
    assert.strictEqual(userDoc?.consent?.marketing?.revokedAt?.source, priorRevokedAt.source, 'revokedAt.source should be preserved from prior revoke');
  });

  test('auth-invalid-action-rejected', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/marketing/email-preferences', {
      action: 'delete',
    });
    assertError(response, 400, 'Invalid action should return 400');
  });

  test('auth-opt-in-is-no-action-and-is-rejected', async () => {
    const http = (await emulator()).http.as('basic');
    // 'opt-in' is NOT accepted: the action is 'subscribe'
    const response = await http.post('omega/marketing/email-preferences', {
      action: 'opt-in',
    });
    assertError(response, 400, '"opt-in" should be rejected (use "subscribe")');
  });

  test('unauthenticated-without-sig-rejected', async () => {
    const { http } = await emulator();
    // Unauthenticated + no sig → email field is required for HMAC path → 400.
    // (No auth means we hit the anonymous path; no email/asmId means missing-required.)
    const response = await http.post('omega/marketing/email-preferences', {
      action: 'unsubscribe',
    });
    assertError(response, 400, 'Unauthenticated request without HMAC fields should 400');
  });

  // ─── What a live run made ───
  test('the-address-is-removed-from-both-providers', { skip: process.env.TEST_EXTENDED_MODE ? false : 'TEST_EXTENDED_MODE not set (removes what a live run wrote)', timeout: SUITE_TIMEOUT }, async (t) => {
    const { http, omega } = await emulator();

    // It lifts the last suppression, and SendGrid adds a contact in a job of its own: one it does not
    // show yet would outlive the delete
    const data = { email: testEmail, asmId: TEST_ASM_ID, action: 'subscribe', sig: generateSig(testEmail) };
    const lifted = await callHandler({ omega, handler, functionName: 'marketing-email-preferences', user: new User({}), data });
    assert.strictEqual(lifted.code, 200, JSON.stringify(lifted.body));
    await t.waitFor(async () => assert.ok(await providerModule('sendgrid').findContact(testEmail), 'SendGrid shows the contact'), { timeout: CASE_TIMEOUT, interval: 2000 });

    assertSuccess(await http.as('admin').delete('omega/marketing/contacts', { email: testEmail }));
  });
});
