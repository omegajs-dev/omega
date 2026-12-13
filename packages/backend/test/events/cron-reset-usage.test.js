/**
 * The daily usage reset cron (`events/cron/daily/reset-usage.js`).
 *
 *  - EVERY counter block under `usage` is reset, whatever its key: the framework's own
 *    anti-abuse gates count on the user doc and carry no catalog entry.
 *  - `usage.overrides` is NEVER touched: an admin granted those credits.
 *  - the day counter resets every day, the month counter only on the 1st.
 *  - one write per user, however many counters moved.
 *
 * No emulator: the cron's collection walk and document write are recorded here, not
 * performed, so the resulting patch can be asserted.
 */

const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const resetUsage = loadHandler(require.resolve('../../dist/omega/events/cron/daily/reset-usage.js'));
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const CATALOG = {
  saves: { name: 'Saves', usage: {} },
  support: { name: 'Priority support' },
};

// One user carrying three kinds of key under `usage`: a catalog feature, a
// framework gate the catalog never defines, and the overrides map.
function userDoc() {
  return {
    saves: { monthly: 40, daily: 4, total: 900 },
    'email-preferences': { monthly: 5, daily: 5, total: 12 },
    overrides: { saves: 500 },
  };
}

/** Run the whole cron over one synthetic user and hand back what it wrote. */
async function runCron() {
  const writes = [];
  const usage = userDoc();

  const doc = {
    id: 'user-647',
    ref: { update: async (patch) => writes.push(patch) },
    data: () => ({ usage: usage }),
  };

  const omega = {
    config: { features: CATALOG },
    firebase: { admin: { firestore: () => ({ recursiveDelete: async () => {}, collection: () => ({}) }) } },
    storage: () => ({ setState: () => ({ write: () => {} }) }),
    utilities: {
      // Every query answers with the one user — the cron dedupes by doc id, so
      // a user found by several field paths is still written once
      iterateCollection: async (handler) => handler({ docs: [doc] }),
    },
  };

  const ctx = { log: () => {}, warn: () => {}, error: () => {}, report: () => {} };
  await resetUsage({ ctx, omega, context: {} });

  return { writes, usage };
}

describe('Daily usage reset cron', () => {
  test('every counter block resets — a counter the catalog never defined included', async () => {
    const { writes } = await runCron();

    assert.strictEqual(writes.length, 1, 'one write per user, however many counters moved');

    const written = writes[0].usage;

    assert.strictEqual(written.saves.daily, 0, 'the catalog feature reset');
    assert.strictEqual(written['email-preferences'].daily, 0, 'and so did the framework gate the catalog never defines');
  });

  test('the month counter survives a day that is not the 1st', async () => {
    const { writes } = await runCron();
    const written = writes[0].usage;
    const isFirst = new Date().getDate() === 1;

    assert.strictEqual(written.saves.monthly, isFirst ? 0 : 40, 'the month resets on the 1st and only then');
    assert.strictEqual(written.saves.total, 900, 'the all-time counter never resets');
  });

  test('overrides are never touched — a reset is not a revoke', async () => {
    const { writes } = await runCron();

    assert.deepStrictEqual(writes[0].usage.overrides, { saves: 500 }, 'the granted credits survive the sweep');
  });
});
