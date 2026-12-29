/**
 * Golden-master gate: a `User` built the way @omega.js/backend builds one (the
 * class, with the generators the backend's LIVE user service installs) must
 * reproduce resolveAccount() byte-for-byte.
 *
 * It is a live comparison, not a snapshot: the backend's real user.js installs the
 * generators, so a change there fails here. $randomId is fixed on both sides. $uuid,
 * $apiKey and the stamps of the moment are not injectable in the backend, so each is
 * checked, then replaced with a sentinel before the byte comparison.
 * JSON.stringify equality holds key-order parity beside deepStrictEqual.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
const path = require('path');

const UserService = require(path.join(__dirname, '..', '..', '..', 'backend', 'src', 'omega', 'services', 'user.js'));
const { User, resolveAccount, resolveSubscription } = require('../../src/index.js');
const { stamp } = require('../../src/stamp.js');
const { nameWrittenStamps } = require('../lib/written-stamps.js');

// A stored date `seconds` from the moment this file loads
const fromNow = (seconds) => stamp(stamp().timestampUNIX + seconds);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const API_KEY_RE = /^[A-Za-z0-9]{40,50}$/; // uid-generator, 256-bit base62
const RANDOM_ID = 'gm-rand8';

// A User exactly as the backend builds one, as its stored document
const bemDocument = (fixture) => new User(fixture).toJSON();

// The subscription facts, as the User's getters answer them
const subscriptionOf = (user) => ({
  plan: user.plan,
  active: user.active,
  trialing: user.trialing,
  cancelling: user.cancelling,
  everPaid: user.everPaid,
});

// The account side injects sentinels directly; the @omega.js/backend side generates real
// values that get format-checked and replaced by the same sentinels.
const SENTINEL_GENERATORS = {
  uuid: () => '<uuid>',
  randomId: () => RANDOM_ID,
  apiKey: () => '<apiKey>',
};

function normalizeBem(properties, fixture) {
  // Only generated values need normalizing: fixture-supplied api values pass
  // through both engines untouched and stay byte-comparable as-is.
  if (typeof fixture?.api?.clientId !== 'string') {
    assert.match(properties.api.clientId, UUID_RE, '@omega.js/backend api.clientId should be a v4 uuid');
    properties.api.clientId = '<uuid>';
  }
  if (typeof fixture?.api?.privateKey !== 'string') {
    assert.match(properties.api.privateKey, API_KEY_RE, '@omega.js/backend api.privateKey should be a uid-generator token');
    properties.api.privateKey = '<apiKey>';
  }
  return properties;
}

const clone = (value) => structuredClone(value);

// ─── Fixtures ───

const FIXTURES = {
  'empty object': {},

  'paid premium (everPaid)': {
    auth: { uid: 'user-123', email: 'paid@example.com' },
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'active',
      payment: {
        provider: 'stripe',
        orderId: 'or_123',
        resourceId: 'sub_123',
        frequency: 'monthly',
        unitAmount: 499,
        currency: 'USD',
        startDate: { timestamp: '2026-01-01T00:00:00.000Z', timestampUNIX: 1767225600 },
      },
    },
    api: { clientId: 'existing-client-id', privateKey: 'existing-private-key' },
    affiliate: { code: 'FRIEND', referrals: [{ uid: 'ref-1' }] },
  },

  'active trial': {
    subscription: {
      product: { id: 'premium' },
      status: 'active',
      trial: {
        claimed: true,
        expires: fromNow(86400),
      },
    },
  },

  'expired trial with pending cancellation': {
    subscription: {
      product: { id: 'ultimate' },
      status: 'active',
      trial: {
        claimed: true,
        expires: fromNow(-86400),
      },
      cancellation: {
        pending: true,
        date: fromNow(-90000),
      },
    },
  },

  'suspended subscription': {
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'suspended',
      payment: {
        startDate: { timestamp: '2025-01-01T00:00:00.000Z', timestampUNIX: 1735689600 },
      },
    },
  },

  'junk types (coercion paths)': {
    auth: { uid: 12345, email: null, temporary: 'true' },
    subscription: {
      product: { id: null },
      status: undefined,
      payment: { unitAmount: '499', currency: 840, frequency: 7 },
      trial: { claimed: 1 },
      cancellation: { pending: 0 },
    },
    personal: { gender: null, telephone: { countryCode: '49', national: 'not-a-number' } },
    affiliate: { code: null, referrals: 'not-an-array' },
    metadata: { created: { timestamp: 999, timestampUNIX: 'nope' } },
  },

  'passthrough branches ($passthrough + $template + root keeps unknowns)': {
    roles: { admin: 'true', customRole: true, another: 'yes' },
    flags: { signupProcessed: true, promoSeen: 'twice' },
    usage: {
      requests: { monthly: '5', daily: 2, total: null, last: { id: 'req-9' } },
      customFeature: { monthly: 1 },
    },
    connections: { google: { 'google-sub-1': { token: 'tok', nested: { deep: true } } } },
    attribution: {
      first: { tags: { utm_source: 'newsletter', utm_campaign: 'summer' }, clickIds: { gclid: 'click-1' }, url: 'https://x.example' },
    },
    unknownTopLevel: { should: 'be kept' },
    anotherUnknown: 42,
  },
};

describe('golden-master', () => {
  // The backend's user service asks its instance's utilities for the 8-char id:
  // the one seam, handed a fixed value so both sides agree
  before(() => {
    new UserService({
      utilities: {
        randomId: (options) => {
          assert.deepStrictEqual(options, { size: 8 }, '@omega.js/backend should request an 8-char randomId');
          return RANDOM_ID;
        },
      },
    });
  });
  // User.generators is process-wide: the next suite gets the empty default back.
  after(() => {
    User.generators = {};
  });

  // ─── Byte-parity: resolveAccount vs the backend's new User() ───

  for (const [name, fixture] of Object.entries(FIXTURES)) {
    test(`golden master: ${name}`, () => {
      const started = Date.now();
      const bem = nameWrittenStamps(normalizeBem(bemDocument(clone(fixture)), fixture), started);
      const ours = nameWrittenStamps(resolveAccount(clone(fixture), { generators: SENTINEL_GENERATORS }), started);

      assert.deepStrictEqual(ours, bem);
      assert.strictEqual(JSON.stringify(ours), JSON.stringify(bem), 'key order must match too');
    });

    test(`golden master (subscription getters): ${name}`, () => {
      const bem = new User(clone(fixture));
      const ours = resolveAccount(clone(fixture), { generators: SENTINEL_GENERATORS });

      assert.deepStrictEqual(resolveSubscription(ours), subscriptionOf(bem));
    });
  }

  // No document at all: new User()
  test('golden master: no settings at all', () => {
    const started = Date.now();
    const bem = nameWrittenStamps(normalizeBem(new User().toJSON(), undefined), started);
    const ours = nameWrittenStamps(resolveAccount(undefined, { generators: SENTINEL_GENERATORS }), started);

    assert.deepStrictEqual(ours, bem);
    assert.strictEqual(JSON.stringify(ours), JSON.stringify(bem));
  });

  // resolveSubscription reads a User instance the way it reads the plain document
  test('golden master: resolveSubscription reads a User instance', () => {
    const user = new User(clone(FIXTURES['paid premium (everPaid)']));

    assert.deepStrictEqual(resolveSubscription(user), subscriptionOf(user));
    assert.strictEqual(user.everPaid, true);
  });
});
