/**
 * The daily usage reset cron (`events/cron/daily/reset-usage.js`).
 *
 *  - EVERY counter block under `usage` is reset, whatever its key: the framework's own
 *    anti-abuse gates count on the user doc and carry no catalog entry.
 *  - `usage.overrides` is NEVER touched: an admin granted those credits.
 *  - the day counter resets every day, the month counter only on the 1st.
 *  - one write per user, however many counters moved.
 *
 * The real cron on a real instance, over a project of the case's own on the emulator.
 */
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const resetUsage = loadHandler(require.resolve('../../dist/omega/events/cron/daily/reset-usage.js'));
const Context = require('../../dist/omega/context.js');
const { bootOmega } = require('../lib/_boot-omega.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const CATALOG = {
  saves: { name: 'Saves', usage: {} },
  support: { name: 'Priority support' },
};

const COUNTED = 'users/_test-reset-counted';
const IDLE = 'users/_test-reset-idle';

// One user carrying three kinds of key under `usage`: a catalog feature, a
// framework gate the catalog never defines, and the overrides map.
const USAGE = {
  saves: { monthly: 40, daily: 4, total: 900 },
  'email-preferences': { monthly: 5, daily: 5, total: 12 },
  overrides: { saves: 500 },
};

/** Run the whole cron over that user, one who used nothing and one anonymous counter; answer what it left. */
async function runCron(t) {
  const own = await ownFirestore({
    docs: {
      [COUNTED]: { usage: USAGE },
      [IDLE]: { usage: { saves: { monthly: 0, daily: 0, total: 3 } } },
      'usage/203.0.113.7': { signups: { monthly: 1, daily: 1 } },
    },
  });
  const omega = bootOmega();

  omega.config.features = CATALOG;
  omega.firebase.admin = own.admin;
  // The local store is one file per name on the machine, which a running backend shares
  omega.storage = () => ({ setState: () => ({ write: () => {} }) });

  const update = t.mock.method(own.admin.firestore.DocumentReference.prototype, 'update');

  await resetUsage({ ctx: new Context(omega, {}, { functionName: 'cron-reset-usage' }), omega, context: {} });

  return { updated: update.mock.calls.map((call) => call.this.path), usage: (await own.read(COUNTED)).usage, left: await own.all() };
}

describe('Daily usage reset cron', () => {
  test('every counter block resets, a counter the catalog never defined included', async (t) => {
    const { updated, usage } = await runCron(t);

    assert.deepStrictEqual(updated, [COUNTED], 'one write per user, however many counters moved, and none for a user who used nothing');
    assert.strictEqual(usage.saves.daily, 0, 'the catalog feature reset');
    assert.strictEqual(usage['email-preferences'].daily, 0, 'and so did the framework gate the catalog never defines');
  });

  test('the month counter survives a day that is not the 1st', async (t) => {
    const { usage } = await runCron(t);
    const isFirst = new Date().getDate() === 1;

    assert.strictEqual(usage.saves.monthly, isFirst ? 0 : 40, 'the month resets on the 1st and only then');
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
});
