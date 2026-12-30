/**
 * Unit tests for the User class: the stored document as own fields, the
 * identity overlay and profile, the computed getters, the generators seam,
 * and byte parity with resolveAccount.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { User, resolveAccount, isCharged } = require('../../src/index.js');
const { nameWrittenStamps } = require('../lib/written-stamps.js');

const GETTERS = ['authenticated', 'uid', 'email', 'agreed', 'plan', 'active', 'trialing', 'cancelling', 'everPaid', 'charged'];

// A claimed trial on a paid plan whose cancellation waits for it, ending at `expiresUnix`
const trialUser = (expiresUnix) => new User({
  subscription: {
    product: { id: 'premium' },
    status: 'active',
    trial: { claimed: true, expires: { timestampUNIX: expiresUnix } },
    cancellation: { pending: true },
  },
});

describe('user', () => {
  // ─── Signed out ───
  test('new User() is the signed-out user: basic, inactive, never null', () => {
    const started = Date.now();
    const user = new User();

    assert.strictEqual(user.authenticated, false);
    assert.strictEqual(user.uid, null);
    assert.strictEqual(user.email, null);
    assert.strictEqual(user.plan, 'basic');
    assert.strictEqual(user.active, false);
    assert.strictEqual(user.trialing, false);
    assert.strictEqual(user.cancelling, false);
    assert.strictEqual(user.everPaid, false);
    assert.deepStrictEqual(user.profile, { displayName: null, photoURL: null, emailVerified: false });

    const stored = nameWrittenStamps(user.toJSON(), started);
    const resolved = nameWrittenStamps(resolveAccount({}), started);

    assert.deepStrictEqual(stored, resolved);
    assert.strictEqual(JSON.stringify(stored), JSON.stringify(resolved));
  });

  // ─── Identity overlay & profile ───
  test('identity fills auth only where the document lacks it, and fills profile', () => {
    const identity = {
      uid: 'fb-1',
      email: 'fb@example.com',
      displayName: 'Ada Lovelace',
      photoURL: 'https://example.com/ada.png',
      emailVerified: true,
    };

    const fresh = new User({}, identity);
    assert.strictEqual(fresh.authenticated, true);
    assert.strictEqual(fresh.uid, 'fb-1');
    assert.strictEqual(fresh.email, 'fb@example.com');
    assert.strictEqual(fresh.auth.uid, 'fb-1');
    assert.deepStrictEqual(fresh.profile, {
      displayName: 'Ada Lovelace',
      photoURL: 'https://example.com/ada.png',
      emailVerified: true,
    });

    const existing = new User({ auth: { uid: 'doc-1', email: 'doc@example.com' } }, identity);
    assert.strictEqual(existing.uid, 'doc-1');
    assert.strictEqual(existing.email, 'doc@example.com');
    assert.strictEqual(existing.profile.displayName, 'Ada Lovelace');
  });

  test('profile and the getters never reach the own keys or the serialized shape', () => {
    const user = new User({ subscription: { product: { id: 'premium' } } }, { uid: 'fb-1', email: 'fb@example.com', displayName: 'Ada' });
    const json = JSON.stringify(user);
    // The getter names also spell stored fields deeper down (auth.uid, a status of
    // 'active'), so the check is on the TOP-LEVEL keys the serialized shape carries
    const serializedKeys = Object.keys(JSON.parse(json));

    assert.strictEqual(Object.keys(user).includes('profile'), false);
    assert.strictEqual(serializedKeys.includes('profile'), false);
    assert.strictEqual(json.includes('"displayName"'), false);
    for (const name of GETTERS) {
      assert.strictEqual(Object.keys(user).includes(name), false, `own key: ${name}`);
      assert.strictEqual(serializedKeys.includes(name), false, `serialized: ${name}`);
    }
  });

  test('an identity with no profile fields is named by its email and has a drawn picture, neither of them serialized', () => {
    const user = new User({}, { uid: 'fb-1', email: 'fb.lovelace@example.com' });
    const { displayName, photoURL, emailVerified } = user.profile;

    assert.deepStrictEqual({ displayName, emailVerified }, { displayName: 'fb.lovelace', emailVerified: false });
    assert.strictEqual(new URL(photoURL).hostname, 'ui-avatars.com');
    assert.strictEqual(JSON.stringify(user).includes(photoURL), false);
    assert.strictEqual(JSON.stringify(user).includes(`"${displayName}"`), false);
  });

  // ─── The terms ───
  test('agreed is whether the record says the person agreed to the terms, and nothing else', () => {
    const agreedOf = (status) => new User({ consent: { legal: { status } } }).agreed;

    assert.strictEqual(agreedOf('granted'), true);
    assert.strictEqual(agreedOf('revoked'), false);
    assert.strictEqual(new User().agreed, false, 'a record that says nothing is no agreement');
    assert.strictEqual(new User({ consent: { marketing: { status: 'granted' } } }).agreed, false, 'nor is the mailing box');
  });

  // ─── Subscription getters ───
  test('an active paid plan reads plan, active and everPaid', () => {
    const user = new User({
      subscription: {
        product: { id: 'premium' },
        status: 'active',
        payment: { startDate: { timestampUNIX: 1735689600 } },
      },
    });

    assert.strictEqual(user.plan, 'premium');
    assert.strictEqual(user.active, true);
    assert.strictEqual(user.trialing, false);
    assert.strictEqual(user.cancelling, false);
    assert.strictEqual(user.everPaid, true);
  });

  test('an unexpired claimed trial is trialing, and its pending cancel waits for the end', () => {
    const user = trialUser(Math.floor(Date.now() / 1000) + 86400);

    assert.strictEqual(user.trialing, true);
    assert.strictEqual(user.cancelling, false, 'a pending cancel only counts once the trial is over');
    assert.strictEqual(user.plan, 'premium');
  });

  // The getters read the clock on every access: a user made before its trial ends stops trialing with no new User
  test('a trial stops at its expiry on the same user, and its pending cancel counts', async (t) => {
    const user = trialUser(Math.floor(Date.now() / 1000) + 1);

    await t.waitFor(() => assert.strictEqual(user.trialing, false), { timeout: 10000 });
    assert.strictEqual(user.cancelling, true);
  });

  test('a pending cancellation on a paid plan is cancelling', () => {
    const user = new User({
      subscription: { product: { id: 'premium' }, status: 'active', cancellation: { pending: true } },
    });

    assert.strictEqual(user.cancelling, true);
    assert.strictEqual(user.active, true);
    assert.strictEqual(user.plan, 'premium');
  });

  test('a cancelled or suspended paid plan reads basic and inactive', () => {
    for (const status of ['cancelled', 'suspended']) {
      const user = new User({ subscription: { product: { id: 'premium' }, status } });

      assert.strictEqual(user.plan, 'basic', status);
      assert.strictEqual(user.active, false, status);
      assert.strictEqual(user.trialing, false, status);
      assert.strictEqual(user.cancelling, false, status);
    }
  });

  // ─── Whether a payment service charges ───
  for (const [what, charged, subscription] of [
    ['a plan that runs', true, {}],
    ['a trial', true, { trial: { claimed: true, expires: { timestampUNIX: Math.floor(Date.now() / 1000) + 86400 } } }],
    ['a plan whose payment failed', true, { status: 'suspended' }],
    ['one whose payment failed, with a cancellation pending', true, { status: 'suspended', cancellation: { pending: true } }],
    ['a plan with a cancellation pending', false, { cancellation: { pending: true } }],
    ['a cancelled plan', false, { status: 'cancelled' }],
    ['a plan given by hand, which no payment service knows', false, { payment: {} }],
    ['the free plan, whatever payment stands beside it', false, { product: { id: 'basic' } }],
  ]) {
    test(`charged: ${what} is ${charged}`, () => {
      const user = new User({ subscription: { product: { id: 'premium' }, status: 'active', payment: { provider: 'stripe', resourceId: 'sub_1' }, ...subscription } });

      assert.strictEqual(user.charged, charged);
    });
  }

  test('charged: nobody is charged, and a payment service\'s own answer, which names no product, is read alike', () => {
    assert.strictEqual(new User().charged, false);
    assert.strictEqual(isCharged({ status: 'active', cancellation: { pending: false }, payment: { resourceId: 'sub_1' } }), true);
  });

  test('the getters follow an in-place mutation of the subscription', () => {
    const user = new User({ subscription: { product: { id: 'premium' }, status: 'active' } });
    assert.strictEqual(user.plan, 'premium');

    user.subscription.status = 'cancelled';

    assert.strictEqual(user.plan, 'basic');
    assert.strictEqual(user.active, false);
  });

  // ─── Generators ───
  test('User.generators feed the token fields; unset, they resolve to null', (t) => {
    t.after(() => {
      User.generators = {};
    });

    User.generators = { uuid: () => '<uuid>', randomId: () => '<randomId>', apiKey: () => '<apiKey>' };
    const generated = new User();
    assert.strictEqual(generated.api.clientId, '<uuid>');
    assert.strictEqual(generated.api.privateKey, '<apiKey>');
    assert.strictEqual(generated.affiliate.code, '<randomId>');

    User.generators = {};
    const bare = new User();
    assert.strictEqual(bare.api.clientId, null);
    assert.strictEqual(bare.api.privateKey, null);
    assert.strictEqual(bare.affiliate.code, null);
  });

  // ─── Parity with resolveAccount ───
  test('own keys and serialized bytes match resolveAccount, key order included', () => {
    const fixtures = [
      {},
      {
        roles: { admin: true, customRole: true },
        connections: { google: { 'google-sub-1': { token: 'tok' } } },
        unknownTopLevel: { stripped: true },
      },
      {
        auth: { uid: 12345, temporary: 'true' },
        subscription: { payment: { unitAmount: '499' }, trial: { claimed: 1 } },
        usage: { requests: { monthly: '5', last: { timestampUNIX: 1788397430 } } },
      },
    ];

    for (const fixture of fixtures) {
      const started = Date.now();
      const user = new User(fixture);
      const resolved = resolveAccount(fixture);

      assert.deepStrictEqual(Object.keys(user), Object.keys(resolved));
      assert.strictEqual(JSON.stringify(nameWrittenStamps(user.toJSON(), started)), JSON.stringify(nameWrittenStamps(resolved, started)));
    }
  });

  // ─── The cleared discount ───
  test('User.EMPTY_DISCOUNT is the schema\'s own cleared discount node', () => {
    assert.deepStrictEqual(User.EMPTY_DISCOUNT, resolveAccount({}).subscription.discount);
  });
});
