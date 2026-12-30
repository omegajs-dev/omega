/**
 * Test: PUT /admin/users: an admin changes one account. Its plan and end date, its roles, and
 * whether it is turned off, each alone or with the others: every check comes before any write.
 * An account that a payment service charges is neither turned off nor given the free plan.
 *
 * Each case is a whole request to a backend of its own, over a project of its own on the
 * emulators, which holds an admin and Ada, whose record and sign-in the case lays out.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { ADMIN, ownBackend, frontsOf, assertNoneHolds } = require('../../../lib/_request-lines.js');
const { failWrites } = require('../../../lib/_firestore-faults.js');
const { tokenHolding } = require('../../../lib/_signup-lane.js');
const { answerSessions } = require('../../../lib/_deletion-lane.js');
const { ownContext } = require('../../../lib/_own-omega.js');
const { subscriberDocs, subscriptionPayload, stamp } = require('../../../lib/_webhook-harness.js');
const { User } = require('../../../../dist/omega/helpers/account.js');
const { loadHandler } = require('../../../../dist/omega/libraries/load-handler.js');
const onWebhook = loadHandler(require.resolve('../../../../dist/omega/events/firestore/payments-webhooks/on-write.js'));

const EMAIL = 'ada@omegajs-test.dev';
const PASSWORD = 'a-long-password';
const KEY = 'key-of-ada';
// The address Ada signed up from, which her record alone holds
const SIGNUP_IP = '198.51.100.24';

const ADMIN_KEY = 'admin-key-of-the-case';

// Two plans, and a product that is sold once
const PAYMENT = {
  providers: {},
  products: [
    { id: 'basic', name: 'Basic', type: 'subscription', features: {} },
    { id: 'premium', name: 'Premium', type: 'subscription', features: {}, unitAmount: { monthly: 500 } },
    { id: 'credits-100', name: '100 Credits', type: 'one-time', unitAmount: { once: 1000 } },
  ],
};

const BASIC = { product: { id: 'basic', name: 'Basic' }, status: 'active' };

/** Ada's record, with what a case says of it. */
const recordOf = (stored) => ({
  auth: { uid: 'ada', email: EMAIL },
  roles: { admin: false, betaTester: false },
  subscription: BASIC,
  consent: { legal: { status: 'granted', grantedAt: { ip: SIGNUP_IP } } },
  api: { clientId: 'client-of-ada', privateKey: KEY },
  ...stored,
});

/**
 * A backend that holds Ada and an admin, each with a record and a sign-in.
 * @param {object} t - The case
 * @param {object} [stored] - The parts of Ada's record the case is about
 * @param {object} [options]
 * @param {object} [options.auth] - What her sign-in holds beside her id and her address
 * @param {Object<string, object>} [options.docs] - The documents beside the two records, by path
 * @param {Object<string, string>} [options.env] - Vars set on its own env
 * @returns {Promise<object>} ownBackend's answer, and `put(body, key)`: one request, the admin's unless a key
 *   names another caller, `null` nobody, or `ADMIN_KEY` the admin key; `ada()`, her record as it stands
 */
async function backendOf(t, stored, { auth, docs, env } = {}) {
  const backend = await ownBackend(t, {
    docs: { ...ADMIN.docs, 'users/ada': recordOf(stored), ...docs },
    config: { payment: PAYMENT },
    env: { OMEGA_ADMIN_KEY: ADMIN_KEY, ...env },
  });
  const { errors } = await backend.admin.auth().importUsers([
    { uid: 'ada', email: EMAIL, ...auth },
    { uid: 'admin-1', email: ADMIN.docs['users/admin-1'].auth.email },
  ]);
  assert.deepStrictEqual(errors, []);

  return {
    ...backend,
    ada: () => backend.read('users/ada'),
    put: (body, key = ADMIN.key) => backend.ask({
      path: '/omega/admin/users',
      method: 'PUT',
      body,
      ...(key === ADMIN_KEY ? { headers: { 'omega-admin-key': key } } : { key }),
    }),
  };
}

/** What a request was answered, which must be a 200. */
function answered({ status, text }) {
  assert.strictEqual(status, 200, text);

  return JSON.parse(text);
}

/** That a request was refused with `status`, in words that hold each of `words`. */
function assertRefused({ status, text }, expected, ...words) {
  assert.strictEqual(status, expected, text);
  assert.deepStrictEqual(words.filter((word) => !text.includes(word)), [], `the refusal says ${words.join(' and ')}: ${text}`);
}

describe('PUT /admin/users: the plan', () => {
  test('a plan and its last day are on the record under the plan\'s own name, count at once, and are in the answer', async (t) => {
    const { put, ada } = await backendOf(t);
    const { user } = answered(await put({ uid: 'ada', plan: 'premium', expires: '2027-01-31T23:59:59Z' }));
    const { subscription, metadata } = await ada();

    assert.deepStrictEqual(subscription, {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      expires: { timestamp: '2027-01-31T23:59:59.000Z', timestampUNIX: 1801439999 },
    });
    assert.strictEqual(metadata.tag, 'admin/users');
    assert.ok(metadata.updated.timestampUNIX > 0, 'the change is dated');
    assert.deepStrictEqual([user.uid, user.plan, user.subscriptionStatus], ['ada', 'premium', 'active']);
  });

  test('a cancelled plan that is given again is active again', async (t) => {
    const { put, ada } = await backendOf(t, { subscription: { product: { id: 'premium', name: 'Premium' }, status: 'cancelled' } });

    answered(await put({ uid: 'ada', plan: 'premium' }));

    assert.strictEqual((await ada()).subscription.status, 'active');
  });

  for (const [what, plan] of [['a plan the brand does not sell', 'premum'], ['a product that is sold once', 'credits-100']]) {
    test(`${what} is a 400 that names the plans, and changes nothing`, async (t) => {
      const { put, changed } = await backendOf(t);

      assertRefused(await put({ uid: 'ada', plan }), 400, `Unknown plan "${plan}". The plans are basic, premium`);
      assert.deepStrictEqual(await changed(), []);
    });
  }

  for (const [what, expires] of [['is no date', 'soon'], ['no calendar has', '2027-02-31T23:59:59Z']]) {
    test(`a last day that ${what} is a 400 that names it, and changes nothing`, async (t) => {
      const { put, changed } = await backendOf(t);

      assertRefused(await put({ uid: 'ada', expires }), 400, `Unreadable expires "${expires}"`);
      assert.deepStrictEqual(await changed(), []);
    });
  }
});

describe('PUT /admin/users: the roles', () => {
  test('a role that is given joins the ones the person has, and their plan stays', async (t) => {
    const { put, ada } = await backendOf(t, { roles: { betaTester: true } });
    const { user } = answered(await put({ uid: 'ada', roles: { admin: true } }));
    const { roles, subscription } = await ada();

    assert.deepStrictEqual(roles, { betaTester: true, admin: true });
    assert.deepStrictEqual(subscription, BASIC);
    assert.deepStrictEqual(user.roles, roles);
  });

  for (const [what, roles, ...words] of [
    ['a role omega does not know', { moderator: true }, 'Unknown role "moderator". The roles are admin, betaTester, developer, blogger'],
    ['a role that is neither true nor false', { admin: 'yes' }, 'admin'],
  ]) {
    test(`${what} is a 400 that names it, and changes nothing`, async (t) => {
      const { put, changed } = await backendOf(t);

      assertRefused(await put({ uid: 'ada', roles }), 400, ...words);
      assert.deepStrictEqual(await changed(), []);
    });
  }

  test('an admin cannot take the role from their own account, and the admin key can', async (t) => {
    const { put, read, changed } = await backendOf(t);
    const request = { uid: 'admin-1', roles: { admin: false } };

    assertRefused(await put(request), 400, 'You cannot take the admin role from your own account.');
    assert.deepStrictEqual(await changed(), []);

    answered(await put(request, ADMIN_KEY));
    assert.strictEqual((await read('users/admin-1')).roles.admin, false);
  });
});

describe('PUT /admin/users: on or off', () => {
  test('an account that is turned off cannot sign in and its sessions end, and turned on again it can, its record saying each and as it was in all else', async (t) => {
    const { put, ada, ask, admin, projectId } = await backendOf(t);
    await admin.auth().updateUser('ada', { password: PASSWORD });

    // The emulator's own sign-in, in the project of the case
    const signIn = async () => {
      const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword`, {
        method: 'POST',
        headers: { authorization: 'Bearer owner', 'content-type': 'application/json' },
        body: JSON.stringify({ email: EMAIL, password: PASSWORD, targetProjectId: projectId }),
      });
      const { error, localId } = await response.json();

      return error ? error.message : localId;
    };

    // A session begun in the first second Auth takes one of
    const began = Date.parse((await admin.auth().getUser('ada')).tokensValidAfterTime) / 1000;
    const session = tokenHolding(JSON.stringify({
      iss: `https://securetoken.google.com/${projectId}`, aud: projectId, sub: 'ada', user_id: 'ada', auth_time: began, iat: began, exp: began + 3600,
      firebase: { sign_in_provider: 'password', identities: {} },
    }));
    const stateOfSession = () => admin.auth().verifyIdToken(session, true).then(() => 'live', ({ code }) => code);
    const isDisabled = async () => answered(await ask({ path: '/omega/admin/users?uid=ada', key: ADMIN.key })).user.auth.disabled;

    assert.deepStrictEqual([await signIn(), await stateOfSession()], ['ada', 'live'], 'before, she signs in');
    // Auth ends the sessions of the seconds before, and never those of its own second
    await t.waitFor(() => assert.ok(Date.now() >= (began + 1) * 1000), { timeout: SPAWN_TIMEOUT });

    const off = answered(await put({ uid: 'ada', disabled: true }));
    assert.deepStrictEqual([off.user.auth.disabled, await isDisabled(), await signIn()], [true, true, 'USER_DISABLED']);
    assert.strictEqual((await ada()).auth.disabled, true, 'her record says it too');

    const on = answered(await put({ uid: 'ada', disabled: false }));
    assert.deepStrictEqual([on.user.auth.disabled, await isDisabled(), await signIn()], [false, false, 'ada']);
    assert.strictEqual(await stateOfSession(), 'auth/id-token-revoked', 'the session she had is over');

    const { metadata, ...record } = await ada();
    assert.deepStrictEqual(record, recordOf({ auth: { uid: 'ada', email: EMAIL, disabled: false } }));
  });

  test('a visitor, who has a sign-in and no record, is turned off by the sign-in alone, and no record is made', async (t) => {
    const { put, admin, changed } = await backendOf(t);
    const { errors } = await admin.auth().importUsers([{ uid: 'guest' }]);
    assert.deepStrictEqual(errors, []);

    answered(await put({ uid: 'guest', disabled: true }));

    assert.strictEqual((await admin.auth().getUser('guest')).disabled, true);
    assert.deepStrictEqual(await changed(), []);
  });

  test('a change that does not say on or off leaves an account that is off as it is', async (t) => {
    const { put } = await backendOf(t, {}, { auth: { disabled: true } });

    assert.strictEqual(answered(await put({ uid: 'ada', roles: { betaTester: true } })).user.auth.disabled, true);
  });

  test('an admin cannot turn off their own account', async (t) => {
    const { put, admin, changed } = await backendOf(t);

    assertRefused(await put({ uid: 'admin-1', disabled: true }), 400, 'You cannot disable your own account.');
    assert.strictEqual((await admin.auth().getUser('admin-1')).disabled, false);
    assert.deepStrictEqual(await changed(), []);
  });
});

describe('PUT /admin/users: an account that a payment service charges', () => {
  // The plan Ada bought at the test service, which answers from the order
  const ORDER = 'payments-orders/order-1';
  const { [ORDER]: order, 'users/ada': { subscription } } = subscriberDocs({ uid: 'ada', orderId: 'order-1', resourceId: 'sub_1', provider: 'test' });
  const CHARGED = 'Test still charges this account for Premium (sub_1).';

  test('it cannot be turned off, alone or beside other changes: the reason is named, and neither its record nor its sign-in has changed', async (t) => {
    const { put, admin, changed } = await backendOf(t, { subscription }, { docs: { [ORDER]: order } });

    for (const beside of [{}, { roles: { betaTester: true } }, { plan: 'premium', expires: '2027-01-31T23:59:59Z' }]) {
      const refusal = await put({ uid: 'ada', disabled: true, ...beside });

      assertRefused(refusal, 400, CHARGED);
      assert.strictEqual(refusal.code, 'plan-running');
    }

    assert.deepStrictEqual([(await admin.auth().getUser('ada')).disabled, await changed()], [false, []]);
  });

  test('one that is off already is turned on again', async (t) => {
    const { put, ada } = await backendOf(t, { auth: { uid: 'ada', email: EMAIL, disabled: true }, subscription }, { docs: { [ORDER]: order }, auth: { disabled: true } });

    assert.strictEqual(answered(await put({ uid: 'ada', disabled: false })).user.auth.disabled, false);
    assert.strictEqual((await ada()).auth.disabled, false);
  });

  test('it gets the free plan as soon as the service says that its own is cancelled, and not before', async (t) => {
    const { put, ada, admin, changed } = await backendOf(t, { subscription }, { docs: { [ORDER]: order } });
    const request = { uid: 'ada', plan: 'basic' };

    const refusal = await put(request);
    assertRefused(refusal, 400, CHARGED);
    assert.deepStrictEqual([refusal.code, await changed()], ['plan-running', []]);

    // At the service alone: the record has not heard of it yet
    await admin.firestore().doc(ORDER).update({ 'unified.cancellation': { pending: true, date: stamp(stamp().timestampUNIX + 86400) } });
    answered(await put(request));
    assert.strictEqual((await ada()).subscription.product.id, 'basic');
  });

  test('a plan that was given by hand is taken back', async (t) => {
    const { put, ada } = await backendOf(t, { subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active' } });

    answered(await put({ uid: 'ada', plan: 'basic' }));

    assert.strictEqual((await ada()).subscription.product.id, 'basic');
  });

  // Ada's plan ended: her record still says since when she paid, to which service and under what number, and so does her order
  const ENDED = { ...subscription, status: 'cancelled', payment: { ...subscription.payment, startDate: stamp('2026-01-14T12:00:00Z') } };
  const ENDED_ORDER = { [ORDER]: { ...order, unified: ENDED } };

  test('a plan given after a paid one has ended is not charged, and no longer holds the account, whose person still counts as one who has paid', async (t) => {
    const { put, ask, ada, read } = await backendOf(t, { subscription: ENDED }, { docs: ENDED_ORDER });
    answerSessions(t);

    const { user } = answered(await put({ uid: 'ada', plan: 'premium' }));
    assert.deepStrictEqual([user.plan, user.subscriptionStatus, user.charged], ['premium', 'active', false]);
    assert.strictEqual(new User(await ada()).everPaid, true);

    answered(await ask({ path: '/omega/user', method: 'DELETE', body: { uid: 'ada' }, key: ADMIN.key }));
    assert.strictEqual((await read('users-deletions/ada'))?.owner, 'ada');
  });

  // The same plan before its last day, which no service charges either
  const LAST_DAY = stamp(stamp().timestampUNIX + 86400);
  const LEAVING = { ...ENDED, status: 'active', expires: LAST_DAY, cancellation: { pending: true, date: LAST_DAY } };

  for (const [what, old] of [['that has ended', ENDED], ['that is cancelled with time left', LEAVING]]) {
    test(`a plan given over one ${what} is not cancelled with it, and the old one's last event leaves it as it is`, async (t) => {
      const { put, ask, omega, admin, read } = await backendOf(t, { subscription: old }, { docs: { [ORDER]: { ...order, unified: old } } });
      const event = {
        id: 'evt_late',
        provider: 'test',
        status: 'pending',
        raw: { id: 'evt_late', type: 'customer.subscription.deleted', data: { object: { ...subscriptionPayload({ uid: 'ada', orderId: 'order-1', resourceId: 'sub_1' }), status: 'canceled', canceled_at: stamp().timestampUNIX } } },
        owner: 'ada',
        event: { type: 'customer.subscription.deleted', category: 'subscription', resourceType: 'subscription', resourceId: 'sub_1', refundId: null, chargeId: null },
        metadata: { created: stamp() },
      };
      const planOf = ({ plan, subscriptionStatus, charged, record: { subscription: { expires, cancellation } } }) => ({ plan, subscriptionStatus, charged, expires: expires.timestamp, isCancelled: cancellation?.pending === true });
      const given = { plan: 'premium', subscriptionStatus: 'active', charged: false, expires: '2099-03-15T00:00:00.000Z', isCancelled: false };

      assert.deepStrictEqual(planOf(answered(await put({ uid: 'ada', plan: 'premium', expires: '2099-03-15T00:00:00Z' })).user), given);

      await admin.firestore().doc('payments-webhooks/evt_late').set(event);
      await onWebhook({ ctx: ownContext(omega).ctx, change: { before: { data: () => undefined }, after: { data: () => event } }, context: { params: { eventId: event.id } } });

      assert.strictEqual((await read('payments-webhooks/evt_late')).status, 'completed', 'the event was run');
      assert.deepStrictEqual(planOf(answered(await ask({ path: '/omega/admin/users?uid=ada', key: ADMIN.key })).user), given);
    });
  }

  test('a plan given while the service still runs one leaves the account charged', async (t) => {
    const { put } = await backendOf(t, { subscription }, { docs: { [ORDER]: order } });

    assert.strictEqual(answered(await put({ uid: 'ada', plan: 'premium', expires: '2099-03-15T00:00:00Z' })).user.charged, true);
  });

  test('an open checkout with no plan holds neither the free plan nor turning off', async (t) => {
    const now = stamp().timestampUNIX;
    const checkout = { id: 'order-9', provider: 'stripe', owner: 'ada', status: 'pending', productId: 'premium', type: 'subscription', raw: { id: 'cs_9', expires_at: now + 3600 }, metadata: { created: stamp(now - 3600) } };
    const { put } = await backendOf(t, {}, { docs: { 'payments-intents/order-9': checkout } });

    assert.strictEqual(answered(await put({ uid: 'ada', plan: 'basic' })).user.plan, 'basic');
    assert.strictEqual(answered(await put({ uid: 'ada', disabled: true })).user.auth.disabled, true);
  });
});

describe('PUT /admin/users: what it refuses', () => {
  test('a request that names no change is a 400 that names the four there are', async (t) => {
    const { put, changed } = await backendOf(t);

    assertRefused(await put({ uid: 'ada' }), 400, 'disabled', 'plan', 'expires', 'roles');
    assert.deepStrictEqual(await changed(), []);
  });

  test('a request that names no account is a 400', async (t) => {
    const { put, changed } = await backendOf(t);

    assertRefused(await put({ plan: 'premium' }), 400, 'uid');
    assert.deepStrictEqual(await changed(), []);
  });

  test('an account nobody has is a 404, and no record is made', async (t) => {
    const { put, changed } = await backendOf(t);

    for (const change of [{ plan: 'premium' }, { roles: { betaTester: true } }, { disabled: true }]) {
      assertRefused(await put({ uid: 'nobody', ...change }), 404);
    }

    assert.deepStrictEqual(await changed(), []);
  });

  test('one field that is wrong stops the ones beside it that are right', async (t) => {
    const { put, admin, changed } = await backendOf(t);

    for (const change of [
      { disabled: true, plan: 'premum' },
      { disabled: true, plan: 'premium', roles: { moderator: true } },
      { disabled: true, roles: { betaTester: true }, expires: 'soon' },
    ]) {
      assertRefused(await put({ uid: 'ada', ...change }), 400);
    }

    assertRefused(await put({ uid: 'admin-1', plan: 'premium', disabled: true }), 400);
    assert.deepStrictEqual(await changed(), []);
    assert.strictEqual((await admin.auth().getUser('ada')).disabled, false);
  });

  test('an account with no sign-in cannot be turned off, and the plan sent along is not given', async (t) => {
    const { put, admin, changed } = await backendOf(t);
    await admin.auth().deleteUser('ada');

    assertRefused(await put({ uid: 'ada', disabled: true, plan: 'premium' }), 404);
    assert.deepStrictEqual(await changed(), []);
  });

  for (const environment of ['testing', 'development']) {
    test(`on a ${environment} backend, nobody signed in is a 401, and a person who is no admin a 403, also for their own account`, async (t) => {
      const { put, admin, changed } = await backendOf(t, {}, { env: { OMEGA_ENVIRONMENT: environment } });

      for (const change of [{ roles: { admin: true } }, { plan: 'premium' }, { disabled: true }]) {
        assertRefused(await put({ uid: 'ada', ...change }, null), 401);
        assertRefused(await put({ uid: 'ada', ...change }, KEY), 403);
      }

      assert.deepStrictEqual(await changed(), []);
      assert.strictEqual((await admin.auth().getUser('ada')).disabled, false);
    });
  }
});

describe('PUT /admin/users: what it says', () => {
  const CHANGE = { uid: 'ada', plan: 'premium', roles: { admin: true } };

  for (const [who, key, name] of [['an admin', ADMIN.key, 'admin-1'], ['the admin key', ADMIN_KEY, 'the admin key']]) {
    test(`one line of the log names the account, ${who} who changed it, and each value before and after`, async (t) => {
      const { put } = await backendOf(t);
      const { status, text, lines } = await put(CHANGE, key);

      assert.strictEqual(status, 200, text);

      const changes = lines.filter((line) => line.includes('Changed by'));
      assert.strictEqual(changes.length, 1, lines.join('\n'));
      assert.ok(changes[0].endsWith(`Changed by ${name}: plan basic to premium, roles.admin false to true`), changes[0]);
      assert.strictEqual(frontsOf(changes)[0].uid, 'ada');
      assertNoneHolds(lines, [EMAIL, ...ADMIN.named]);
    });
  }

  // The record and the sign-in are two writes, so the second can fail after the first
  const OFF = { uid: 'ada', disabled: true };
  const RECORD_LINE = 'Changed by admin-1: auth.disabled false to true';
  const saidOf = (lines) => lines.filter((line) => line.includes('Changed by')).map((line) => line.slice(line.indexOf('Changed by')));

  test('an account that is turned off is two lines, the record\'s first', async (t) => {
    const { put } = await backendOf(t);
    const { status, text, lines } = await put(OFF);

    assert.strictEqual(status, 200, text);
    assert.deepStrictEqual(saidOf(lines), [RECORD_LINE, 'Changed by admin-1: disabled false to true']);
  });

  test('a record that cannot be written leaves the sign-in on, and no line says a change', async (t) => {
    const { put, admin, changed } = await backendOf(t);
    failWrites(admin, (docPath) => docPath === 'users/ada');
    const { status, text, lines } = await put(OFF);

    assert.strictEqual(status, 500, text);
    assert.strictEqual((await admin.auth().getUser('ada')).disabled, false);
    assert.deepStrictEqual([await changed(), saidOf(lines)], [[], []]);
  });

  test('a sign-in that cannot be switched leaves the changed record with its line, the key refused already, and the same call again ends well', async (t) => {
    const { put, ask, admin } = await backendOf(t);
    const outOfReach = t.mock.method(admin.auth(), 'updateUser', async () => { throw new Error('Auth is out of reach'); });
    const { status, text, lines } = await put(OFF);

    assert.strictEqual(status, 500, text);
    assert.deepStrictEqual(saidOf(lines), [RECORD_LINE]);
    assertRefused(await ask({ path: '/omega/user', key: KEY }), 401, 'This account has been disabled. Please contact support.');

    outOfReach.mock.restore();
    assert.strictEqual(answered(await put(OFF)).user.auth.disabled, true);
  });

  test('the answer is the account as GET /admin/users reads it, without its API key, and no line of the log holds it', async (t) => {
    const { put, ask } = await backendOf(t);
    const answer = await put(CHANGE);
    const { success, user } = answered(answer);

    assert.strictEqual(success, true);
    assert.deepStrictEqual(user, answered(await ask({ path: '/omega/admin/users?uid=ada', key: ADMIN.key })).user);
    assert.strictEqual(user.record.api.clientId, 'client-of-ada', 'the record is in it');
    assert.ok(!answer.text.includes(KEY), answer.text);
    assertNoneHolds(answer.lines, [KEY, SIGNUP_IP]);
  });
});
