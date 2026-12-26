/**
 * The last known account: the copy every target keeps of it, the User that comes back out of one,
 * and until when a paid plan counts in an account that could not be read again. When a target
 * writes its copy and reads it back is account-holder.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { User, savedAccount, restoreAccount, renewalDate } = require('../../src/index.js');
const { stamp } = require('../../src/stamp.js');

const HOUR = 60 * 60;
const DAY = 24 * HOUR;
// The second each case starts at, on a clock of its own
const NOW = 1767312000;

const ADA = { uid: 'ada', email: 'ada@brand.test', displayName: 'Ada Lovelace', photoURL: 'https://img.brand.test/ada.png', emailVerified: true };

const PAID = { product: { id: 'pro' }, status: 'active', payment: { startDate: stamp(NOW - DAY) } };
const RECORD = {
  subscription: { ...PAID, expires: stamp(NOW + DAY) },
  roles: { betaTester: true, editor: true },
  usage: { credits: { monthly: 7 }, overrides: { credits: 500 } },
  api: { clientId: 'client-1', privateKey: 'the-key' },
  personal: { name: { first: 'Ada', last: 'Lovelace' } },
  consent: { legal: { status: 'granted' } },
};

/** The copy as a store hands it back: every target keeps it as text. */
const stored = (saved) => JSON.parse(JSON.stringify(saved));

/** What a person may use now. */
const facts = ({ plan, active, trialing, cancelling, everPaid }) => ({ plan, active, trialing, cancelling, everPaid });

describe('saved-account', () => {
  // ─── The copy ───
  test('the copy is what a page shows of the person and what decides what they may use, and nothing else', () => {
    const user = new User(RECORD, ADA);
    const { subscription, roles, usage } = user.toJSON();

    assert.deepStrictEqual(savedAccount(user), {
      user: {
        authenticated: true,
        uid: 'ada',
        email: 'ada@brand.test',
        profile: { displayName: 'Ada Lovelace', photoURL: 'https://img.brand.test/ada.png' },
        subscription,
        roles,
        usage,
      },
    });
    assert.strictEqual(savedAccount(new User()), null, 'and nobody signed in leaves none');
  });

  test('a copy that was kept as text gives the person back, with their plan, their roles and their counters', () => {
    const user = restoreAccount(stored(savedAccount(new User(RECORD, ADA))), ADA);

    assert.deepStrictEqual(
      { authenticated: user.authenticated, uid: user.uid, email: user.email, displayName: user.profile.displayName },
      { authenticated: true, uid: 'ada', email: 'ada@brand.test', displayName: 'Ada Lovelace' },
    );
    assert.strictEqual(user.subscription.product.id, 'pro');
    assert.deepStrictEqual([user.roles.betaTester, user.roles.editor, user.roles.admin], [true, true, false]);
    assert.deepStrictEqual([user.usage.credits.monthly, user.usage.overrides.credits], [7, 500]);
  });

  for (const [named, saved] of [
    ['no copy', () => null],
    ['the copy of somebody else', () => stored(savedAccount(new User(RECORD, { uid: 'bob', email: 'bob@brand.test' })))],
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
