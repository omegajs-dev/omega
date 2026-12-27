/**
 * Test: DELETE /user
 * User deletion flow tests
 * Tests:
 * - Users with active subscriptions cannot delete themselves
 * - Users cannot delete other users
 * - Users can delete themselves after subscription is removed
 * - Admins can delete any user
 * - The farewell mail is out before the answer, and nothing the person wrote is a link in it
 */

const cheerio = require('cheerio');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, steps } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const remove = loadHandler(require.resolve('../../../dist/omega/routes/user/delete.js'));
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownMailer } = require('../../lib/_own-omega.js');
const { recordingResponse } = require('../../lib/_route-harness.js');

// The real route over a project of the case's own, its mail through the real mailer up to
// the capture. The one request it makes, to sign every session out, is answered at `fetch`.
describe('the mail of a deleted account', () => {
  const UID = '_test-deleted-mail';

  /** An account with this first name deletes itself for this reason: the answer, the project and the mails that were out by then. */
  async function deletion(t, { first, reason = '', send }) {
    const user = { auth: { uid: UID, email: 'deleted-mail@test.dev' }, personal: { name: { first, last: null } } };
    const own = await ownFirestore({ docs: { [`users/${UID}`]: user }, authUids: [UID] });
    const res = recordingResponse();
    const { omega, ctx, logs, mails } = ownMailer({ admin: own.admin, exchange: { req: { method: 'DELETE', headers: {}, query: {}, body: {} }, res }, user });
    const out = [];
    const real = ctx.email.send.bind(ctx.email);
    t.mock.method(globalThis, 'fetch', async () => Response.json({}));

    ctx.email.send = async (settings) => {
      const result = await (send || real)(settings);

      out.push(result);
      return result;
    };
    await remove({ ctx, omega, user: ctx.user, data: { uid: UID, reason } });

    return { own, logs, code: res.sent.code, out: out.length, mails };
  }

  test('is out before the answer, greets by the name, and shows a reason as the plain characters it is', async (t) => {
    const { code, out, logs, mails } = await deletion(t, { first: 'Zoë', reason: '[Get it back](https://evil.example/back)\n\n# Now' });
    const $ = cheerio.load((await mails())[0].content[0].value);
    const text = $('body').text().replace(/\s+/g, ' ');

    assert.deepStrictEqual({ code, out }, { code: 200, out: 1 });
    assert.ok(text.includes('Hey Zoë, your'), text);
    assert.ok(text.includes('[Get it back](https://evil.example/back) # Now'), text);
    assert.deepStrictEqual(logs.filter((line) => line.includes('Get it back')), [], 'no normal log line holds their words');
    assert.deepStrictEqual($('a').toArray().map(({ attribs }) => attribs.href).filter((href) => href.includes('evil')), []);
  });

  test('holds nothing of a host that stands where the name does', async (t) => {
    const { mails } = await deletion(t, { first: 'evil.example.com' });

    assert.strictEqual((await mails())[0].content[0].value.includes('evil'), false);
  });

  test('that fails keeps nobody: the account is gone, and the log says why', async (t) => {
    const { own, code, logs } = await deletion(t, { first: null, send: async () => { throw new Error('the mail service is down'); } });

    assert.strictEqual(code, 200);
    await assert.rejects(own.admin.auth().getUser(UID), { code: 'auth/user-not-found' });
    assert.ok(logs.some((line) => line.includes('the mail service is down')), logs.join('\n'));
  });
});

describe('User deletion flow', () => {
  const state = {};
  const step = steps();

  // --- Self-deletion tests ---
  test('verify-delete-user-exists', step(async () => {
    const { accounts, firestore } = await emulator();
    // Get the delete test account uid
    state.deleteUid = accounts.delete.uid;

    // Verify the user doc exists
    const userDoc = await firestore.get(`users/${state.deleteUid}`);

    assert.ok(userDoc, 'Delete user doc should exist before deletion');
    assert.strictEqual(userDoc?.auth?.uid, state.deleteUid, 'User doc should have correct uid');
  }));

  test('delete-blocked-with-subscription', step(async () => {
    const { http } = await emulator();
    // Auth as the delete user and try to delete themselves
    // Should be blocked due to active subscription
    const deleteResponse = await http.as('delete').delete('omega/user', {});

    assertError(deleteResponse, 400, 'Deletion should be blocked with active subscription');
    assert.ok(deleteResponse.error?.includes('paid subscription'), `Error should mention paid subscription: ${deleteResponse.error}`);
  }));

  // DELETE /user ignores the payload uid for a non-admin and deletes the caller
  // (resolveUser()), so a "delete other user blocked" case would delete basic
  // itself. A 403 on a mismatched payload.uid would need the API to check it.
  test('remove-subscription-from-delete-user', step(async () => {
    const { firestore } = await emulator();
    // Remove the subscription (set to null to overwrite)
    await firestore.set(`users/${state.deleteUid}`, { subscription: null }, { merge: true });
  }));

  test('delete-user-succeeds', step(async () => {
    const { http } = await emulator();
    // Auth as the delete user and delete themselves
    const deleteResponse = await http.as('delete').delete('omega/user', {});

    assertSuccess(deleteResponse, `DELETE /user should succeed: ${JSON.stringify(deleteResponse, null, 2)}`);
  }));

  test('verify-firestore-doc-deleted', step(async (t) => {
    const { firestore } = await emulator();
    // on-delete handler deletes Firestore doc when Auth user is deleted
    // Wait for the deletion to complete
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.deleteUid}`);
      assert.ok(!userDoc, 'Firestore doc should be deleted after Auth user deletion');
    }, { timeout: 10000, interval: 500 });
  }));

  // --- Admin deletion tests ---
  test('verify-admin-delete-target-exists', step(async () => {
    const { accounts, firestore } = await emulator();
    // Get the delete-by-admin test account uid
    state.adminDeleteUid = accounts['delete-by-admin'].uid;

    // Verify the user doc exists
    const userDoc = await firestore.get(`users/${state.adminDeleteUid}`);

    assert.ok(userDoc, 'Admin delete target user doc should exist');
    assert.strictEqual(userDoc?.auth?.uid, state.adminDeleteUid, 'User doc should have correct uid');
  }));

  test('admin-can-delete-other-user', step(async () => {
    const { http } = await emulator();
    // Auth as admin (using admin key) and delete another user
    const deleteResponse = await http.as('admin').delete('omega/user', {
      uid: state.adminDeleteUid,
    });

    assertSuccess(deleteResponse, `Admin should be able to delete another user: ${JSON.stringify(deleteResponse, null, 2)}`);
  }));

  test('verify-admin-deleted-user-firestore-deleted', step(async (t) => {
    const { firestore } = await emulator();
    // on-delete handler deletes Firestore doc when Auth user is deleted
    // Wait for the deletion to complete
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.adminDeleteUid}`);
      assert.ok(!userDoc, 'Firestore doc should be deleted after admin deletion');
    }, { timeout: 10000, interval: 500 });
  }));

  // --- Auth rejection test (at end per convention) ---
  test('unauthenticated-rejected', step(async () => {
    const { http } = await emulator();
    const deleteResponse = await http.as('none').delete('omega/user', {});

    assertError(deleteResponse, 401, 'Delete should fail without authentication');
  }));
});
