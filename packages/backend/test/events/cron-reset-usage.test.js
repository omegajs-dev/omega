/**
 * The daily usage reset cron (`events/cron/daily/reset-usage.js`).
 *
 *  - the catalog's counted features FIND an account. EVERY counter block it has is then reset.
 *  - `usage.overrides` is NEVER touched: an admin granted those credits.
 *  - the day counter resets every day, the month counter only on the UTC 1st, but for a
 *    counter used since that midnight.
 *  - one write per user, however many counters moved.
 *  - what others write meanwhile stays, and a mirror record is reset like the account.
 *
 * The real cron on a real instance, over a project of the case's own on the emulator.
 */
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const resetUsage = loadHandler(require.resolve('../../dist/omega/events/cron/daily/reset-usage.js'));
const Context = require('../../dist/omega/context.js');
const { bootOmega } = require('../lib/_boot-omega.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const assert = require('node:assert/strict');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { describe, test, applyEnv } = require('@omega.js/backend/test');

const CATALOG = {
  saves: { name: 'Saves', usage: { mirror: ['teams'] } },
  posts: { name: 'Posts', usage: { mirror: ['teams'] } },
  exports: { name: 'Exports', usage: {} },
  support: { name: 'Priority support' },
};

const PRODUCTS = [{ id: 'basic', name: 'Basic', features: { saves: 1000, exports: 1000 } }];

const COUNTED_UID = '_test-reset-counted';
const COUNTED = `users/${COUNTED_UID}`;
const IDLE = 'users/_test-reset-idle';

// Midnight UTC, when the schedule runs the reset: a day within a month, and the 1st
const WITHIN_MONTH = Date.parse('2026-03-10T00:00:00.000Z');
const ON_THE_FIRST = Date.parse('2026-03-01T00:00:00.000Z');
const MINUTE = 60 * 1000;

// A limit of five, reached last month, under a name the catalog does not have
const FIVE_LAST_MONTH = { monthly: 5, daily: 5, total: 5, last: stamp('2026-02-20T12:00:00.000Z') };

// One user carrying three kinds of key under `usage`: a catalog feature, a
// framework gate the catalog never defines, and the overrides map.
const USAGE = {
  saves: { monthly: 40, daily: 4, total: 900 },
  'email-preferences': { monthly: 5, daily: 5, total: 12 },
  overrides: { saves: 500 },
};

/** A project holding `docs`, an instance on it, and `reset()`, the whole cron over it. */
async function cronOver(docs) {
  const own = await ownFirestore({ docs });
  const omega = bootOmega();

  Object.assign(omega.config, { features: CATALOG, payment: { products: PRODUCTS } });
  omega.firebase.admin = own.admin;
  // The local store is one file per name on the machine, which a running backend shares
  omega.storage = () => ({ setState: () => ({ write: () => {} }) });

  return { ...own, omega, reset: () => resetUsage({ ctx: new Context(omega, {}, { functionName: 'cron-reset-usage' }), omega, context: {} }) };
}

/** Run it over that user, one who used nothing and one anonymous counter; answer what it left. */
async function runCron(t) {
  const { admin, read, all, reset } = await cronOver({
    [COUNTED]: { usage: USAGE },
    [IDLE]: { usage: { saves: { monthly: 0, daily: 0, total: 3 } } },
    'usage/203.0.113.7': { signups: { monthly: 1, daily: 1 } },
  });
  const update = t.mock.method(admin.firestore.DocumentReference.prototype, 'update');

  await reset();

  return { updated: update.mock.calls.map((call) => call.this.path), usage: (await read(COUNTED)).usage, left: await all() };
}

/** Run `land` once, as the first query that finds `docPath` answers: after the reset read it, before it writes. */
function landAfterRead(t, admin, docPath, land) {
  const { prototype } = admin.firestore.Query;
  const { get } = prototype;
  let landed = false;

  t.mock.method(prototype, 'get', async function (...args) {
    const answer = await get.apply(this, args);
    if (!landed && answer.docs.some(({ ref }) => ref.path === docPath)) {
      landed = true;
      await land();
    }
    return answer;
  });
}

describe('Daily usage reset cron', () => {
  test('every counter block resets, a counter the catalog never defined included', async (t) => {
    const { updated, usage } = await runCron(t);

    assert.deepStrictEqual(updated, [COUNTED], 'one write per user, however many counters moved, and none for a user who used nothing');
    assert.strictEqual(usage.saves.daily, 0, 'the catalog feature reset');
    assert.strictEqual(usage['email-preferences'].daily, 0, 'and so did the framework gate the catalog never defines');
  });

  test('the month counter survives a UTC day that is not the 1st, though the machine\'s zone says the 1st', async (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'Pacific/Kiritimati' }));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-31T12:00:00.000Z') });
    const { usage } = await runCron(t);

    assert.strictEqual(usage.saves.monthly, 40, 'January 31st in UTC keeps the month, whatever day it is at UTC+14');
    assert.strictEqual(usage.saves.total, 900, 'the all-time counter never resets');
  });

  test('the month counter resets on the UTC 1st, though the machine\'s zone is still on the last day', async (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-01T03:00:00.000Z') });
    const { usage } = await runCron(t);

    assert.strictEqual(usage.saves.monthly, 0, 'February 1st in UTC resets the month, though it is still January 31st in Los Angeles');
    assert.strictEqual(usage.saves.total, 900, 'the all-time counter never resets');
  });

  test('overrides are never touched: a reset is not a revoke', async (t) => {
    const { usage } = await runCron(t);

    assert.deepStrictEqual(usage.overrides, { saves: 500 }, 'the granted credits survive the sweep');
  });

  test('the anonymous counters are deleted whole, and no user goes with them', async (t) => {
    const { left } = await runCron(t);

    assert.deepStrictEqual([...left.keys()].sort(), [COUNTED, IDLE]);
  });

  test('the total of all visitors of the day that ended goes with them, and the one of the day that began stays', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: WITHIN_MONTH });
    const { all, reset } = await cronOver({
      'usage/signed-out-2026-03-09': { daily: 1, told: true },
      'usage/signed-out-2026-03-10': { daily: 2 },
      'usage/203.0.113.7': { exports: { monthly: 1, daily: 1, total: 1 } },
    });

    await reset();

    assert.deepStrictEqual(await all(), new Map([['usage/signed-out-2026-03-10', { daily: 2 }]]));
  });

  test('a use and a credit that land while it runs stay: the day is 0, the month and the total hold the use', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: WITHIN_MONTH });
    // Used yesterday: omega writes the date with each use
    const saves = { ...USAGE.saves, last: stamp('2026-03-09T12:00:00.000Z') };
    const { admin, omega, read, reset } = await cronOver({ [COUNTED]: { usage: { ...USAGE, saves } } });
    landAfterRead(t, admin, COUNTED, async () => {
      await new Context(omega).usage.forUser(COUNTED_UID).consume('saves');
      await admin.firestore().doc(COUNTED).set({ usage: { overrides: { exports: 50 } } }, { merge: true });
    });

    await reset();

    const { saves: { monthly, daily, total }, overrides } = (await read(COUNTED)).usage;
    assert.deepStrictEqual({ monthly, daily, total }, { monthly: 41, daily: 0, total: 901 });
    assert.deepStrictEqual(overrides, { saves: 500, exports: 50 });
  });

  test('a second run changes nothing more', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: ON_THE_FIRST });
    const { all, reset } = await cronOver({ [COUNTED]: { usage: USAGE }, 'teams/team-a': { name: 'Team A', usage: { saves: USAGE.saves } } });

    await reset();
    const afterOne = await all();
    await reset();

    assert.deepStrictEqual(await all(), afterOne);
  });

  test('a person whose only counter is of a limit typed in a brand\'s code is left alone', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: ON_THE_FIRST });
    const { changed, reset } = await cronOver({ [COUNTED]: { usage: { invites: FIVE_LAST_MONTH } } });

    await reset();

    assert.deepStrictEqual(await changed(), []);
  });

  test('a person who asked for five confirm links last month, and used nothing else, gets the next one after it ran', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: ON_THE_FIRST });
    const { omega, reset } = await cronOver({ [COUNTED]: { usage: { 'confirm-address': FIVE_LAST_MONTH } } });

    await reset();
    const { used } = await new Context(omega).usage.forUser(COUNTED_UID).consume('confirm-address', 1, { limit: 5 });

    assert.strictEqual(used, 1);
  });

  test('a team used on the 1st before it runs, by a member who never used the feature, keeps that one use', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: ON_THE_FIRST + MINUTE });
    const saves = { monthly: 40, daily: 4, total: 900, last: stamp('2026-02-20T12:00:00.000Z') };
    const { omega, read, reset } = await cronOver({
      [COUNTED]: { owns: { teams: ['team-a'] } },
      'teams/team-a': { usage: { saves } },
      'teams/team-b': { usage: { saves } },
    });

    await new Context(omega).usage.forUser(COUNTED_UID).consume('saves');
    await reset();

    const { monthly, daily, total } = (await read('teams/team-a')).usage.saves;
    assert.deepStrictEqual({ monthly, daily, total }, { monthly: 1, daily: 1, total: 901 });
    assert.deepStrictEqual((await read('teams/team-b')).usage.saves, { ...saves, monthly: 0, daily: 0 }, 'a team nobody used since is reset');
  });
});

for (const { day, now, isFirst } of [
  { day: 'on a day within the month', now: WITHIN_MONTH, isFirst: false },
  { day: 'on the 1st', now: ON_THE_FIRST, isFirst: true },
]) {
  describe(`What the reset leaves ${day}`, () => {
    test('a request that read its numbers before the reset and counts after it starts from 0', async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now });
      const { omega, read, reset } = await cronOver({ [COUNTED]: { usage: { saves: { monthly: 30, daily: 4, total: 900 } } } });
      const late = new Context(omega).usage.forUser(COUNTED_UID);

      await late.read('saves');
      await reset();
      await late.consume('saves');

      const { monthly, daily, total } = (await read(COUNTED)).usage.saves;
      assert.deepStrictEqual({ monthly, daily, total }, { monthly: isFirst ? 1 : 31, daily: 1, total: 901 });
    });

    test('a mirror record has the mirrored feature reset, and keeps all else it holds', async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now });
      const team = { name: 'Team A', seats: 12, usage: { saves: { monthly: 40, daily: 4, total: 900 }, exports: { monthly: 7, daily: 7, total: 7 } } };
      // No account counted on it today, so its month alone is above 0
      const quiet = { name: 'Team B', usage: { saves: { monthly: 9, daily: 0, total: 20 } } };
      const { read, reset } = await cronOver({ 'teams/team-a': team, 'teams/team-b': quiet });

      await reset();

      assert.deepStrictEqual(await read('teams/team-a'), { ...team, usage: { ...team.usage, saves: { monthly: isFirst ? 0 : 40, daily: 0, total: 900 } } });
      assert.deepStrictEqual(await read('teams/team-b'), { ...quiet, usage: { saves: { monthly: isFirst ? 0 : 9, daily: 0, total: 20 } } });
    });

    for (const [record, docPath] of [['an account', COUNTED], ['a mirror record', 'teams/team-a']]) {
      test(`${record} keeps a counter used since midnight, and the one used before it is reset`, async (t) => {
        // The job runs two minutes into the day: one use came before it, the other just before midnight
        t.mock.timers.enable({ apis: ['Date'], now: now + 2 * MINUTE });
        const today = { monthly: isFirst ? 1 : 41, daily: 1, total: 901, last: stamp(new Date(now + MINUTE)) };
        const yesterday = { monthly: 7, daily: 3, total: 70, last: stamp(new Date(now - MINUTE)) };
        const { read, reset } = await cronOver({ [docPath]: { usage: { saves: today, posts: yesterday } } });

        await reset();

        assert.deepStrictEqual((await read(docPath)).usage, { saves: today, posts: { ...yesterday, monthly: isFirst ? 0 : 7, daily: 0 } });
      });
    }
  });
}
