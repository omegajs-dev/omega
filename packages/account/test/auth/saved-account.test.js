/**
 * The last known account: the copy every target keeps of it, whole but for the secrets, the User
 * that comes back out of one, and until when a paid plan counts in an account that could not be
 * read again. When a target writes its copy and reads it back is account-holder.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { USER_SCHEMA, User, savedAccount, restoreAccount, renewalDate } = require('../../src/index.js');
const { stamp } = require('../../src/stamp.js');

const HOUR = 60 * 60;
const DAY = 24 * HOUR;
// The second each case starts at, on a clock of its own
const NOW = 1767312000;

const ADA = { uid: 'ada', email: 'ada@brand.test', displayName: 'Ada Lovelace', photoURL: 'https://img.brand.test/ada.png', emailVerified: true };

const PAID = { product: { id: 'pro' }, status: 'active', payment: { startDate: stamp(NOW - DAY) } };

// A value for each kind of field, none of them what the schema gives by itself.
const VALUES = { string: 'a word', number: 7, boolean: true, array: ['one', 'two'] };

/** A part of the schema with each field it names filled. */
function filled(part) {
  // The schema's short word for a date
  if (typeof part === 'string') return stamp(NOW - DAY);
  if (typeof part.type === 'string') return VALUES[part.type];

  return Object.fromEntries(Object.entries(part).filter(([name]) => !name.startsWith('$')).map(([name, field]) => [name, filled(field)]));
}

// What opens a door by itself, in a record that has everything.
const SECRETS = ['key-of-ada', 'access-of-ada', 'refresh-of-ada'];
const linked = (id, name) => ({ type: 'oauth2', token: { access_token: SECRETS[1], refresh_token: SECRETS[2] }, identity: { id, name } });

// Every part of the schema filled, what a part holds under names of its own beside it, and a brand's own field.
const EVERY = filled(USER_SCHEMA);
const RECORD = {
  ...EVERY,
  auth: { uid: 'ada', email: 'ada@brand.test', temporary: true },
  subscription: { ...EVERY.subscription, product: { id: 'pro', name: 'Pro' }, status: 'active', expires: stamp(NOW + DAY) },
  roles: { ...EVERY.roles, editor: true },
  usage: { credits: { monthly: 7, daily: 2, total: 40, last: stamp(NOW) }, overrides: { credits: 500 } },
  owns: { teams: ['team-1'] },
  api: { clientId: 'client-1', privateKey: SECRETS[0] },
  // An account, one that is not connected yet, and one in the old shape, a level higher
  connections: { twitch: { 77: linked('77', 'Ada on Twitch'), 78: { lease: 'begun' } }, google: linked('g-1', 'Ada on Google') },
  attribution: { ...EVERY.attribution, last: { ...EVERY.attribution.last, tags: { utm_source: 'mail' }, clickIds: { gclid: 'click-1' } } },
  trackingConsent: { analytics: true },
  consent: { ...EVERY.consent, legal: { ...EVERY.consent.legal, status: 'granted' } },
  notes: { created: 3, pinned: ['n1'] },
};

/** The copy as a store hands it back: every target keeps it as text. */
const stored = (saved) => JSON.parse(JSON.stringify(saved));

/** What a person may use now. */
const facts = ({ plan, active, trialing, cancelling, everPaid }) => ({ plan, active, trialing, cancelling, everPaid });

const GETTERS = Object.entries(Object.getOwnPropertyDescriptors(User.prototype)).filter(([, { get }]) => get).map(([name]) => name);
const derived = (user) => Object.fromEntries(GETTERS.map((name) => [name, user[name]]));

/** Each field the schema fills with an API key: its name, and whether its part, or one around that, names it a secret. */
function apiKeysIn(part, around = []) {
  const secrets = [...around, ...(part.$secret || [])];

  return Object.entries(part).filter(([, field]) => typeof field === 'object' && field !== null).flatMap(([name, field]) => (
    field.default === '$apiKey' ? [{ name, isNamed: secrets.includes(name) }] : apiKeysIn(field, secrets)
  ));
}

describe('saved-account', () => {
  // ─── The copy ───
  test('the copy says who the person is, alone where their record was not read, and nobody signed in leaves none', () => {
    const user = new User(RECORD, ADA);

    for (const isRead of [true, false]) {
      const { authenticated, uid, email, profile } = savedAccount(user, { isRead }).user;
      assert.deepStrictEqual(
        { authenticated, uid, email, displayName: profile.displayName, photoURL: profile.photoURL },
        { authenticated: true, uid: 'ada', email: 'ada@brand.test', displayName: 'Ada Lovelace', photoURL: 'https://img.brand.test/ada.png' },
      );
    }
    assert.deepStrictEqual(Object.keys(savedAccount(user, { isRead: false }).user).sort(), ['authenticated', 'email', 'profile', 'uid']);
    assert.strictEqual(savedAccount(new User()), null);
  });

  test('an account that comes back out of its copy reads as the server\'s in every field and every getter, the brand\'s own too, and each secret alone reads null', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: NOW * 1000 });
    const user = new User(RECORD, ADA);
    const whole = stored(user);
    const expected = structuredClone(whole);
    expected.api.privateKey = null;
    expected.connections.twitch[77].token = null;
    expected.connections.google.token = null;

    const back = restoreAccount(stored(savedAccount(user)), ADA);

    assert.deepStrictEqual(stored(back), expected);
    assert.deepStrictEqual(derived(back), derived(user));
    assert.deepStrictEqual(back.profile, user.profile);
    assert.deepStrictEqual(stored(user), whole, 'and the account it was made of keeps its secrets');
  });

  test('no API key and no token of a connected service stands in the text of a copy, one in the old one-level shape included', () => {
    const user = new User(RECORD, ADA);
    const secretsIn = (value) => SECRETS.filter((secret) => JSON.stringify(value).includes(secret));

    assert.deepStrictEqual(secretsIn(user), SECRETS, 'the premise: the record holds each');
    assert.deepStrictEqual([true, false].flatMap((isRead) => secretsIn(savedAccount(user, { isRead }))), []);
  });

  test('every field the schema fills by itself with an API key is named a secret', () => {
    const keys = apiKeysIn(USER_SCHEMA);

    assert.notStrictEqual(keys.length, 0);
    assert.deepStrictEqual(keys.filter(({ isNamed }) => !isNamed), []);
  });

  for (const [named, saved] of [
    ['no copy', () => null],
    ['the copy of somebody else', () => stored(savedAccount(new User({ ...RECORD, auth: { uid: 'bob', email: 'bob@brand.test' } }, { uid: 'bob', email: 'bob@brand.test' })))],
    ['the copy of an older omega, the whole record of the same person', () => ({ user: { ...RECORD, auth: { uid: 'ada', email: 'ada@brand.test' } }, denied: false })],
  ]) {
    test(`${named} gives nobody back`, () => {
      assert.strictEqual(restoreAccount(saved(), ADA), null);
    });
  }

  // ─── The date ───
  const trial = (claimed, expires) => ({ claimed, expires: stamp(expires) });
  for (const [named, subscription, date] of [
    ['the end of the paid period', { expires: stamp(NOW) }, NOW],
    ['the end of a claimed trial where it is the later one', { expires: stamp(NOW), trial: trial(true, NOW + DAY) }, NOW + DAY],
    ['the end of the paid period where a claimed trial ended before it', { expires: stamp(NOW), trial: trial(true, NOW - DAY) }, NOW],
    ['the end of the paid period where nobody claimed the trial', { expires: stamp(NOW), trial: trial(false, NOW + DAY) }, NOW],
    ['the end of a claimed trial where the provider names no other date', { trial: trial(true, NOW) }, NOW],
    ['none, where the record names no date', {}, null],
  ]) {
    test(`the renewal date is ${named}`, () => {
      assert.strictEqual(renewalDate(new User({ subscription: { ...PAID, ...subscription } }).subscription), date);
    });
  }

  const COUNTS = { plan: 'pro', active: true, trialing: false, cancelling: false, everPaid: true };
  const OVER = { plan: 'basic', active: false, trialing: false, cancelling: false, everPaid: true };
  for (const [named, subscription, before] of [
    ['a paid plan', { expires: stamp(NOW + DAY) }, COUNTS],
    ['a trial that has a date of its own alone', { trial: trial(true, NOW + DAY) }, { ...COUNTS, trialing: true }],
    ['a plan cancelled with time left', { expires: stamp(NOW + DAY), cancellation: { pending: true } }, { ...COUNTS, cancelling: true }],
  ]) {
    test(`${named} counts in a kept account until its date, and is over after it on the same User, its stored fields as they were`, (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: NOW * 1000 });
      const user = new User({ subscription: { ...PAID, ...subscription } }, ADA, { stale: true });
      const record = JSON.stringify(user.subscription);

      t.mock.timers.tick((DAY - 1) * 1000);
      assert.deepStrictEqual(facts(user), before, 'a second before');
      t.mock.timers.tick(2 * 1000);
      assert.deepStrictEqual(facts(user), OVER, 'a second after');

      assert.strictEqual(JSON.stringify(user.subscription), record);
    });
  }

  test('a copy that comes back is a kept account: its plan is over once its date has passed', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: NOW * 1000 });
    const saved = stored(savedAccount(new User(RECORD, ADA)));
    assert.strictEqual(restoreAccount(saved, ADA).plan, 'pro');

    t.mock.timers.tick((DAY + 1) * 1000);

    assert.strictEqual(restoreAccount(saved, ADA).plan, 'basic');
  });

  test('a paid plan with no date at all stays in a kept account', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: NOW * 1000 });
    const user = new User({ subscription: PAID }, ADA, { stale: true });

    t.mock.timers.tick(2 * 365 * DAY * 1000);

    assert.deepStrictEqual(facts(user), COUNTS);
  });

  // The backend builds every person this way, and a renewal can reach a record hours after its date.
  // A brand's own key of the same name says nothing of how the account was come by.
  test('an account that was read goes by its status, whatever its date and a key `stale` of the brand\'s own', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: NOW * 1000 });
    const user = new User({ stale: true, subscription: { ...PAID, expires: stamp(NOW - HOUR) } }, ADA);

    assert.deepStrictEqual([user.stale, facts(user)], [true, COUNTS]);
  });
});
