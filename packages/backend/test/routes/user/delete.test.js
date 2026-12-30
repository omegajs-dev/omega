/**
 * Test: DELETE /user
 * - An account whose plan is still charged, or whose checkout can still be paid, stays, whoever
 *   asks, and the refusal says why
 * - Once the plan is over the person can delete it, and an admin can, a visitor's sign-in too.
 *   Nobody else can
 * - The farewell mail is out before the answer, and nothing the person wrote is a link in it
 * - It says what the brand keeps, leaves no copy of itself, and goes to nobody who never signed up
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
const { ADMIN, ownBackend } = require('../../lib/_request-lines.js');
const { answerSessions } = require('../../lib/_deletion-lane.js');
const { OTHER_MODE, paidSubscription, subscriberDocs, stamp, stripeAccount, stripeError, withStripe } = require('../../lib/_webhook-harness.js');

// Each case is a whole request to a backend of its own, over a project of its own, which holds
// Ada, an admin and a visitor. The call that ends the sessions is answered, and counted.
describe('the checks before an account is deleted', () => {
  const KEY = 'key-of-ada';
  const ADMIN_KEY = 'admin-key-of-the-case';
  const HERSELF = { key: KEY };
  const AN_ADMIN = { key: ADMIN.key };

  const NOW = stamp().timestampUNIX;
  const IN_A_WEEK = stamp(NOW + (7 * 86400));

  /** Ada's record, her sign-up finished, on the free plan unless the case says otherwise. */
  const recordOf = (subscription = { product: { id: 'basic', name: 'Basic' }, status: 'active' }) => ({
    'users/ada': {
      owner: 'ada',
      auth: { uid: 'ada', email: 'ada@omegajs-test.dev' },
      api: { clientId: 'client-of-ada', privateKey: KEY },
      flags: { signupProcessed: true },
      subscription,
    },
  });

  /** Ada with the plan she bought, on her record and on its order, running unless `state` says otherwise. */
  function planOf(state = {}, provider = 'test') {
    const subscription = { ...paidSubscription({ resourceId: 'sub_1', orderId: 'order-1', provider }), ...state };

    return { ...subscriberDocs({ uid: 'ada', ...subscription.payment, subscription }), ...recordOf(subscription) };
  }

  const CHECKOUT = {
    'payments-intents/order-9': { id: 'order-9', provider: 'stripe', owner: 'ada', status: 'pending', productId: 'premium', type: 'subscription', raw: { id: 'cs_9', expires_at: NOW + 3600 }, metadata: { created: stamp(NOW - 3600) } },
  };

  /**
   * A backend that holds these documents beside Ada's record.
   * @param {object} t - The case
   * @param {Object<string, object>} [docs] - The documents, by path
   * @returns {Promise<object>} ownBackend's answer, and `remove(caller, body)`: one request; `signIns()`, every
   *   uid with one; `signOuts()`, how often the sessions were ended
   */
  async function backendOf(t, docs = {}) {
    const backend = await ownBackend(t, { docs: { ...ADMIN.docs, ...recordOf(), ...docs }, env: { OMEGA_ADMIN_KEY: ADMIN_KEY, PAYPAL_CLIENT_SECRET: '' } });
    const { admin, ask } = backend;
    const { errors } = await admin.auth().importUsers([{ uid: 'ada', email: 'ada@omegajs-test.dev' }, { uid: 'visitor' }]);
    assert.deepStrictEqual(errors, []);

    return {
      ...backend,
      remove: (caller, body = {}) => ask({ path: '/omega/user', method: 'DELETE', body, ...caller }),
      signIns: async () => (await admin.auth().listUsers()).users.map(({ uid }) => uid).sort(),
      signOuts: answerSessions(t),
    };
  }

  /** That Ada has her sign-in, her sessions and her record, and that nothing else was written. */
  async function assertUntouched({ signIns, signOuts, changed }) {
    assert.deepStrictEqual([await signIns(), signOuts(), await changed()], [['ada', 'visitor'], 0, []]);
  }

  for (const [what, docs, code, words] of [
    ['whose plan runs', planOf(), 'plan-running', 'Your plan Premium is still being charged.'],
    ['with no plan and an open checkout', CHECKOUT, 'checkout-open', 'A checkout you opened can still be paid until '],
  ]) {
    test(`a person ${what} is refused with the reason, and nothing of theirs is gone`, async (t) => {
      const backend = await backendOf(t, docs);

      const { status, text, code: said } = await backend.remove(HERSELF);

      assert.deepStrictEqual([status, said], [400, code], text);
      assert.ok(text.startsWith(words), text);
      await assertUntouched(backend);
    });
  }

  for (const [who, caller] of [['an admin', AN_ADMIN], ['the admin key', { headers: { 'omega-admin-key': ADMIN_KEY } }]]) {
    test(`${who} is refused for that person too, and reads which plan to end`, async (t) => {
      const backend = await backendOf(t, planOf());

      const { status, text, code } = await backend.remove(caller, { uid: 'ada' });

      assert.deepStrictEqual([status, code], [400, 'plan-running'], text);
      assert.ok(text.startsWith('Test still charges this account for Premium (sub_1).'), text);
      await assertUntouched(backend);
    });
  }

  test('a person who names another account is a 403, and neither of the two has changed', async (t) => {
    const backend = await backendOf(t);

    const { status, text } = await backend.remove(HERSELF, { uid: 'visitor' });

    assert.strictEqual(status, 403, text);
    await assertUntouched(backend);
  });

  test('a person whose plan is cancelled with time left goes', async (t) => {
    const backend = await backendOf(t, planOf({ expires: IN_A_WEEK, cancellation: { pending: true, date: IN_A_WEEK } }));

    const { status, text } = await backend.remove(HERSELF);

    assert.strictEqual(status, 200, text);
    assert.deepStrictEqual([await backend.signIns(), backend.signOuts()], [['visitor'], 1]);
    assert.strictEqual((await backend.read('users-deletions/ada'))?.owner, 'ada', 'and the rest of theirs goes with it');
  });

  for (const [what, stripe] of [
    ['does not answer', stripeAccount({ unreachable: ['*'] })],
    ['has the plan in its other mode, where the key does not reach', { subscriptions: { retrieve: async () => { throw stripeError('missing', OTHER_MODE.test); } } }],
  ]) {
    test(`a payment service that ${what} is a 503, and nothing has changed`, async (t) => {
      const backend = await backendOf(t, planOf({}, 'stripe'));

      const { status, text } = await withStripe(stripe, () => backend.remove(HERSELF));

      assert.strictEqual(status, 503, text);
      await assertUntouched(backend);
    });
  }

  // The brand has no key for PayPal, and an old order of Ada's still names it
  for (const [who, caller, names] of [['the person', HERSELF, []], ['an admin, who reads which service and which plan it is about', AN_ADMIN, ['PayPal', 'Premium']]]) {
    test(`a payment service that cannot be asked is a 503 for ${who}`, async (t) => {
      const backend = await backendOf(t, { ...planOf({}, 'paypal'), ...recordOf() });

      const { status, text } = await backend.remove(caller, { uid: 'ada' });

      assert.strictEqual(status, 503, text);
      assert.deepStrictEqual(names.filter((name) => !text.includes(name)), [], text);
      await assertUntouched(backend);
    });
  }

  test('an admin deletes a visitor\'s sign-in, which has no record, and an id nobody has is a 404', async (t) => {
    const backend = await backendOf(t);

    const nobody = await backend.remove(AN_ADMIN, { uid: 'nobody' });
    assert.strictEqual(nobody.status, 404, nobody.text);
    await assertUntouched(backend);

    const visitor = await backend.remove(AN_ADMIN, { uid: 'visitor' });
    assert.strictEqual(visitor.status, 200, visitor.text);
    assert.deepStrictEqual(await backend.signIns(), ['ada']);
  });

  // Firebase refuses to look for any of them, which says as much as finding nobody
  test('an id no account can have is a 404 too: one that is too long, and one that is empty or blank', async (t) => {
    const backend = await backendOf(t);

    for (const uid of ['u'.repeat(129), '', '   ']) {
      const { status, text } = await backend.remove(AN_ADMIN, { uid });

      assert.strictEqual(status, 404, `"${uid}": ${text}`);
    }
    await assertUntouched(backend);
  });
});

// The real route over a project of the case's own, its mail through the real mailer up to
// the capture. The one request it makes, to sign every session out, is answered at `fetch`.
describe('the mail of a deleted account', () => {
  const UID = '_test-deleted-mail';
  const personOf = (first, isFinished = true) => ({
    owner: UID, auth: { uid: UID, email: 'deleted-mail@test.dev' }, flags: { signupProcessed: isFinished }, personal: { name: { first, last: null } },
  });
  const exchange = () => ({ req: { method: 'DELETE', headers: {}, query: {}, body: {} }, res: recordingResponse() });

  /** An account with this first name, its sign-up finished or not, deletes itself for this reason, at a brand whose config says <records>: the answer, the project and the mails that were out by then. */
  async function deletion(t, { first = null, isFinished, reason = '', records = {}, send }) {
    const user = personOf(first, isFinished);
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

  // The cases above are of a finished one, and each has its mail
  test('is made for nobody who never finished the sign-up, and the account goes all the same', async (t) => {
    const { own, code, out } = await deletion(t, { isFinished: false });

    assert.deepStrictEqual([code, out], [200, 0]);
    await assert.rejects(own.admin.auth().getUser(UID), { code: 'auth/user-not-found' });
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
    assert.ok(deleteResponse.error?.includes('is still being charged'), `Error should say that the plan is charged: ${deleteResponse.error}`);
  }));

  test('end-the-plan-of-the-delete-user', step(async () => {
    const { firestore } = await emulator();
    const { subscription } = await firestore.get(`users/${state.deleteUid}`);

    // On the record (null, to overwrite) and at the test service, which answers from the order
    await firestore.set(`users/${state.deleteUid}`, { subscription: null }, { merge: true });
    await firestore.set(`payments-orders/${subscription.payment.orderId}`, { unified: { status: 'cancelled' } }, { merge: true });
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
