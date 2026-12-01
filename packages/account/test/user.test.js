/**
 * Unit tests for the User class: the stored document as own fields, the
 * identity overlay and profile, the computed getters, the generators seam,
 * and byte parity with resolveAccount.
 */
const { describe, test, expect, mock } = require('@omega.js/devkit/test');

const { User, resolveAccount } = require('../src/index.js');

const FIXED_NOW_MS = 1783300000000; // 2026-07-06T01:06:40.000Z
const FIXED_NOW_UNIX = Math.floor(FIXED_NOW_MS / 1000);

const GETTERS = ['authenticated', 'uid', 'email', 'plan', 'active', 'trialing', 'cancelling', 'everPaid'];

describe('user', () => {
  // ─── Signed out ───
  test('new User() is the signed-out user: basic, inactive, never null', (t) => {
    mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
    t.after(() => mock.timers.reset());

    const user = new User();

    expect(user.authenticated).toBe(false);
    expect(user.uid).toBe(null);
    expect(user.email).toBe(null);
    expect(user.plan).toBe('basic');
    expect(user.active).toBe(false);
    expect(user.trialing).toBe(false);
    expect(user.cancelling).toBe(false);
    expect(user.everPaid).toBe(false);
    expect(user.profile).toStrictEqual({ displayName: null, photoURL: null, emailVerified: false });
    expect(user.toJSON()).toStrictEqual(resolveAccount({}));
    expect(JSON.stringify(user)).toBe(JSON.stringify(resolveAccount({})));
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
    expect(fresh.authenticated).toBe(true);
    expect(fresh.uid).toBe('fb-1');
    expect(fresh.email).toBe('fb@example.com');
    expect(fresh.auth.uid).toBe('fb-1');
    expect(fresh.profile).toStrictEqual({
      displayName: 'Ada Lovelace',
      photoURL: 'https://example.com/ada.png',
      emailVerified: true,
    });

    const existing = new User({ auth: { uid: 'doc-1', email: 'doc@example.com' } }, identity);
    expect(existing.uid).toBe('doc-1');
    expect(existing.email).toBe('doc@example.com');
    expect(existing.profile.displayName).toBe('Ada Lovelace');
  });

  test('profile and the getters never reach the own keys or the serialized shape', () => {
    const user = new User({ subscription: { product: { id: 'premium' } } }, { uid: 'fb-1', email: 'fb@example.com', displayName: 'Ada' });
    const json = JSON.stringify(user);
    // The getter names also spell stored fields deeper down (auth.uid, a status of
    // 'active'), so the check is on the TOP-LEVEL keys the serialized shape carries
    const serializedKeys = Object.keys(JSON.parse(json));

    expect(Object.keys(user).includes('profile')).toBe(false);
    expect(serializedKeys.includes('profile')).toBe(false);
    expect(json.includes('"displayName"')).toBe(false);
    for (const name of GETTERS) {
      expect(Object.keys(user).includes(name), `own key: ${name}`).toBe(false);
      expect(serializedKeys.includes(name), `serialized: ${name}`).toBe(false);
    }
  });

  test('an identity with no profile fields still yields the one profile shape', () => {
    const user = new User({}, { uid: 'fb-1', email: 'fb@example.com' });

    expect(user.profile).toStrictEqual({ displayName: null, photoURL: null, emailVerified: false });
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

    expect(user.plan).toBe('premium');
    expect(user.active).toBe(true);
    expect(user.trialing).toBe(false);
    expect(user.cancelling).toBe(false);
    expect(user.everPaid).toBe(true);
  });

  test('an unexpired claimed trial is trialing, and stops at its expiry', (t) => {
    mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
    t.after(() => mock.timers.reset());

    const user = new User({
      subscription: {
        product: { id: 'premium' },
        status: 'active',
        trial: { claimed: true, expires: { timestampUNIX: FIXED_NOW_UNIX + 86400 } },
        cancellation: { pending: true },
      },
    });

    expect(user.trialing).toBe(true);
    expect(user.cancelling, 'a pending cancel only counts once the trial is over').toBe(false);
    expect(user.plan).toBe('premium');

    // The getters read the clock on every access: past the expiry, the trial is over
    mock.timers.tick(86400 * 1000 + 1000);
    expect(user.trialing).toBe(false);
    expect(user.cancelling).toBe(true);
  });

  test('a pending cancellation on a paid plan is cancelling', () => {
    const user = new User({
      subscription: { product: { id: 'premium' }, status: 'active', cancellation: { pending: true } },
    });

    expect(user.cancelling).toBe(true);
    expect(user.active).toBe(true);
    expect(user.plan).toBe('premium');
  });

  test('a cancelled or suspended paid plan reads basic and inactive', () => {
    for (const status of ['cancelled', 'suspended']) {
      const user = new User({ subscription: { product: { id: 'premium' }, status } });

      expect(user.plan, status).toBe('basic');
      expect(user.active, status).toBe(false);
      expect(user.trialing, status).toBe(false);
      expect(user.cancelling, status).toBe(false);
    }
  });

  test('the getters follow an in-place mutation of the subscription', () => {
    const user = new User({ subscription: { product: { id: 'premium' }, status: 'active' } });
    expect(user.plan).toBe('premium');

    user.subscription.status = 'cancelled';

    expect(user.plan).toBe('basic');
    expect(user.active).toBe(false);
  });

  // ─── Generators ───
  test('User.generators feed the token fields; unset, they resolve to null', (t) => {
    t.after(() => {
      User.generators = {};
    });

    User.generators = { uuid: () => '<uuid>', randomId: () => '<randomId>', apiKey: () => '<apiKey>' };
    const generated = new User();
    expect(generated.api.clientId).toBe('<uuid>');
    expect(generated.api.privateKey).toBe('<apiKey>');
    expect(generated.affiliate.code).toBe('<randomId>');

    User.generators = {};
    const bare = new User();
    expect(bare.api.clientId).toBe(null);
    expect(bare.api.privateKey).toBe(null);
    expect(bare.affiliate.code).toBe(null);
  });

  // ─── Parity with resolveAccount ───
  test('own keys and serialized bytes match resolveAccount, key order included', (t) => {
    mock.timers.enable({ apis: ['Date'], now: FIXED_NOW_MS });
    t.after(() => mock.timers.reset());

    const fixtures = [
      {},
      {
        roles: { admin: true, customRole: true },
        connections: { google: { 'google-sub-1': { token: 'tok' } } },
        unknownTopLevel: { stripped: true },
      },
      {
        auth: { uid: 12345, temporary: 'true' },
        subscription: { payment: { price: '4.99' }, trial: { claimed: 1 } },
        usage: { requests: { monthly: '5', last: { timestampUNIX: 1788397430 } } },
      },
    ];

    for (const fixture of fixtures) {
      const user = new User(fixture);

      expect(Object.keys(user)).toStrictEqual(Object.keys(resolveAccount(fixture)));
      expect(JSON.stringify(user)).toBe(JSON.stringify(resolveAccount(fixture)));
    }
  });

  // ─── The cleared discount ───
  test('User.EMPTY_DISCOUNT is the schema\'s own cleared discount node', () => {
    expect(User.EMPTY_DISCOUNT).toStrictEqual(resolveAccount({}).subscription.discount);
  });
});
