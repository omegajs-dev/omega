/**
 * Test: DELETE /user
 * User deletion flow tests
 * Tests:
 * - Users with active subscriptions cannot delete themselves
 * - Users cannot delete other users
 * - Users can delete themselves after subscription is removed
 * - Admins can delete any user
 * - The farewell mail is out before the answer, and nothing the person wrote is a link in it
 * - It says what the brand keeps, and leaves no copy of itself
 */

const cheerio = require('cheerio');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, steps, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const remove = loadHandler(require.resolve('../../../dist/omega/routes/user/delete.js'));
const { deepMerge } = require('../../../dist/vendor/config/merge.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownMailer, ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { recordingResponse } = require('../../lib/_route-harness.js');

// The real route over a project of the case's own, its mail through the real mailer up to
// the capture. The one request it makes, to sign every session out, is answered at `fetch`.
describe('the mail of a deleted account', () => {
  const UID = '_test-deleted-mail';
  const personOf = (first) => ({ owner: UID, auth: { uid: UID, email: 'deleted-mail@test.dev' }, personal: { name: { first, last: null } } });
  const exchange = () => ({ req: { method: 'DELETE', headers: {}, query: {}, body: {} }, res: recordingResponse() });

  /** An account with this first name deletes itself for this reason, at a brand whose config says <records>: the answer, the project and the mails that were out by then. */
  async function deletion(t, { first = null, reason = '', records = {}, send }) {
    const user = personOf(first);
    const own = await ownFirestore({ docs: { [`users/${UID}`]: user }, authUids: [UID] });
    const { req, res } = exchange();
    const { omega, ctx, logs, mails } = ownMailer({ admin: own.admin, exchange: { req, res }, user });
    const out = [];
    const real = ctx.email.send.bind(ctx.email);
    t.mock.method(globalThis, 'fetch', async () => Response.json({}));
    omega.config.records = deepMerge(omega.config.records, records);

    ctx.email.send = async (settings) => {
      const result = await (send || real)(settings);

      out.push(result);
      return result;
    };
    await remove({ ctx, omega, user: ctx.user, data: { uid: UID, reason } });

    return { own, logs, code: res.sent.code, out: out.length, mails };
  }

  /** A mail's page, and the words on it. */
  function read({ content: [{ value }] }) {
    const $ = cheerio.load(value);

    return { $, text: $('body').text().replace(/\s+/g, ' ') };
  }

  test('is out before the answer, greets by the name, and shows a reason as the plain characters it is', async (t) => {
    const { code, out, logs, mails } = await deletion(t, { first: 'Zoë', reason: '[Get it back](https://evil.example/back)\n\n# Now' });
    const { $, text } = read((await mails())[0]);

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

  const BOOKS = 'Your account, address and name are taken out of them.';
  const SHARED = 'What somebody else still needs stays, without you in it.';
  const NO_BOOKS = Object.fromEntries(['orders', 'intents', 'webhooks', 'disputes'].map((name) => [`payments-${name}`, { keep: false, reason: 'The books are kept elsewhere' }]));

  // What a brand keeps, and the lines on it that are in the mail
  for (const { brand, records, says } of [
    { brand: 'that adds nothing to omega\'s own rules', records: {}, says: [BOOKS] },
    { brand: 'that keeps no payment record', records: NO_BOOKS, says: [] },
    { brand: 'that keeps an order the seller needs', records: { ...NO_BOOKS, orders: { keep: true, reason: 'The seller still needs the order' } }, says: [SHARED] },
  ]) {
    test(`of a brand ${brand} says what is kept, and calls nothing gone that is not`, async (t) => {
      const { mails } = await deletion(t, { records });
      const { text } = read((await mails())[0]);

      assert.ok(text.includes('is being deleted now, which takes up to two hours'), text);
      assert.deepStrictEqual([BOOKS, SHARED].filter((line) => text.includes(line)), says, text);
      const untrue = ['all associated personal data', 'billing records have been deleted', 'permanently deleted from our systems'];
      assert.deepStrictEqual(untrue.filter((line) => text.includes(line)), []);
    });
  }

  // Production alone delivers, and keeps a copy of what it sent. SendGrid is a cloud, so its one HTTP call is answered here
  test('leaves no copy of itself behind, as every other mail does', async (t) => {
    const user = personOf('Zoë');
    const own = await ownFirestore({ docs: { [`users/${UID}`]: user }, authUids: [UID] });
    const omega = ownOmega({ admin: own.admin, env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined, SENDGRID_API_KEY: 'SG.key-of-the-case' } });
    const { ctx } = ownContext(omega, exchange(), { user });
    const delivered = [];
    t.mock.method(globalThis, 'fetch', async () => Response.json({}));
    t.mock.method(omega.require('@sendgrid/mail').client, 'request', async ({ body }) => {
      delivered.push(body.subject);
      return [{ statusCode: 202, headers: { 'x-message-id': `message-${delivered.length}` }, body: '' }, ''];
    });
    const copies = async () => [...(await own.all()).keys()].filter((docPath) => docPath.startsWith('emails/'));

    await remove({ ctx, omega, user: ctx.user, data: { uid: UID } });
    assert.deepStrictEqual([delivered.length, await copies()], [1, []]);

    await ctx.email.send({ to: user, subject: 'Your order', template: 'order' });
    assert.deepStrictEqual(await copies(), ['emails/message-2']);
  });

  test('that fails keeps nobody: the account is gone, and the log says why', async (t) => {
    const { own, code, logs } = await deletion(t, { send: async () => { throw new Error('the mail service is down'); } });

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
    // The deletion's job removes the doc once Google has told of the deleted Auth user
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.deleteUid}`);
      assert.ok(!userDoc, 'Firestore doc should be deleted after Auth user deletion');
    }, { timeout: SPAWN_TIMEOUT, interval: 500 });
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
    // The deletion's job removes the doc once Google has told of the deleted Auth user
    await t.waitFor(async () => {
      const userDoc = await firestore.get(`users/${state.adminDeleteUid}`);
      assert.ok(!userDoc, 'Firestore doc should be deleted after admin deletion');
    }, { timeout: SPAWN_TIMEOUT, interval: 500 });
  }));

  // --- Auth rejection test (at end per convention) ---
  test('unauthenticated-rejected', step(async () => {
    const { http } = await emulator();
    const deleteResponse = await http.as('none').delete('omega/user', {});

    assertError(deleteResponse, 401, 'Delete should fail without authentication');
  }));
});
