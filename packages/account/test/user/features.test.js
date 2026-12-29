/**
 * Unit tests for the features contract: the shared derivation the backend's gate and
 * the browser's account page BOTH read, so the number that refuses a request and the
 * number a usage card draws can never be two different numbers.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/devkit/test');

const {
  isCountedFeature,
  isPacedFeature,
  featureMirrors,
  dayShare,
  daysInMonth,
  resolveFeature,
  resolveFeatures,
  resolveProduct,
  nextReset,
} = require('../../src/index.js');
const { stamp } = require('../../src/stamp.js');

const CATALOG = {
  saves: { name: 'Saves', icon: 'feather', definition: 'Notes you can save.', usage: { mirror: ['teams'] } },
  exports: { name: 'Exports', icon: 'file-export', usage: { pace: false } },
  support: { name: 'Priority support', icon: 'headset' },
};

const PRODUCT = { id: 'premium', features: { saves: 100, exports: 20, support: true } };

// A 31-day month, so ceil(100 / 31) = 4 is a number the test can name.
const IN_MARCH = new Date('2026-03-10T12:00:00.000Z');

describe('features', () => {
  test('a `usage` block is what makes a feature counted; everything else is a perk', () => {
    assert.strictEqual(isCountedFeature(CATALOG.saves), true);
    assert.strictEqual(isCountedFeature(CATALOG.exports), true);
    assert.strictEqual(isCountedFeature(CATALOG.support), false);
    assert.strictEqual(isCountedFeature(undefined), false);
  });

  test('pacing by day is the default; pace: false opts out', () => {
    assert.strictEqual(isPacedFeature(CATALOG.saves), true, 'no pace named → paced');
    assert.strictEqual(isPacedFeature(CATALOG.exports), false, 'pace: false → a plain monthly counter');
    assert.strictEqual(isPacedFeature(CATALOG.support), false, 'a perk is never paced');
  });

  test('mirrors come from the catalog, never the call site', () => {
    assert.deepStrictEqual(featureMirrors(CATALOG.saves), ['teams']);
    assert.deepStrictEqual(featureMirrors(CATALOG.exports), []);
    assert.deepStrictEqual(featureMirrors(CATALOG.support), []);
  });

  test('the day share is the month limit spread over the days of THIS month', () => {
    assert.strictEqual(daysInMonth(IN_MARCH), 31);
    assert.strictEqual(dayShare(100, IN_MARCH), 4, 'ceil(100/31)');
    assert.strictEqual(dayShare(10, IN_MARCH), 1, 'a small quota still allows one a day');
    assert.strictEqual(dayShare(100, new Date('2026-02-10T12:00:00.000Z')), 4, 'ceil(100/28)');
    assert.strictEqual(dayShare(-1, IN_MARCH), -1, 'unlimited stays unlimited');
    assert.strictEqual(dayShare(0, IN_MARCH), 0, 'nothing stays nothing');
  });

  test('the month is the UTC month, wherever the machine sits', (t) => {
    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'Pacific/Kiritimati' }));
    const lastOfFebruary = new Date('2026-02-28T12:00:00.000Z');

    assert.strictEqual(lastOfFebruary.getDate(), 1, 'the premise: at UTC+14 this instant is already March 1st');
    assert.strictEqual(daysInMonth(lastOfFebruary), 28, 'February has 28 days, as the reset cron counts them');
    assert.strictEqual(dayShare(30, lastOfFebruary), 2, 'ceil(30/28), never ceil(30/31)');
  });

  test('a counted feature resolves the plan number, the day share, and both counters', () => {
    const account = { usage: { saves: { monthly: 30, daily: 2, total: 900 } } };
    const saves = resolveFeature('saves', { catalog: CATALOG, product: PRODUCT, account, now: IN_MARCH });

    assert.strictEqual(saves.name, 'Saves');
    assert.strictEqual(saves.icon, 'feather');
    assert.strictEqual(saves.counted, true);
    assert.strictEqual(saves.limit, 100);
    assert.strictEqual(saves.used, 30);
    assert.strictEqual(saves.left, 70);
    assert.strictEqual(saves.total, 900);
    assert.deepStrictEqual(saves.day, { limit: 4, used: 2, left: 2 });
  });

  test('an unpaced counted feature has no day cap at all', () => {
    const exports_ = resolveFeature('exports', {
      catalog: CATALOG,
      product: PRODUCT,
      account: { usage: { exports: { monthly: 5, daily: 5 } } },
      now: IN_MARCH,
    });

    assert.strictEqual(exports_.limit, 20);
    assert.strictEqual(exports_.day.limit, -1, 'pace: false → the day never refuses');
    assert.strictEqual(exports_.day.left, -1);
  });

  test('a per-user override wins over the plan, and the day share follows it', () => {
    const account = {
      usage: {
        saves: { monthly: 120, daily: 0 },
        overrides: { saves: 300 },
      },
    };
    const saves = resolveFeature('saves', { catalog: CATALOG, product: PRODUCT, account, now: IN_MARCH });

    assert.strictEqual(saves.planLimit, 100, 'the plan still says what the plan says');
    assert.strictEqual(saves.override, 300);
    assert.strictEqual(saves.limit, 300, 'the override is the number that counts');
    assert.strictEqual(saves.left, 180);
    assert.strictEqual(saves.day.limit, 10, 'ceil(300/31), derived from the EFFECTIVE number');
  });

  test('unlimited is -1 all the way through', () => {
    const unlimited = resolveFeature('saves', {
      catalog: CATALOG,
      product: { id: 'pro', features: { saves: -1 } },
      account: { usage: { saves: { monthly: 5000, daily: 400 } } },
      now: IN_MARCH,
    });

    assert.strictEqual(unlimited.limit, -1);
    assert.strictEqual(unlimited.left, -1);
    assert.deepStrictEqual(unlimited.day, { limit: -1, used: 400, left: -1 });
  });

  test('a perk carries the product value and no counters', () => {
    const support = resolveFeature('support', { catalog: CATALOG, product: PRODUCT, account: {} });

    assert.strictEqual(support.counted, false);
    assert.strictEqual(support.value, true);
    assert.strictEqual(support.limit, 0);
    assert.strictEqual(support.day.limit, -1);
  });

  test('a feature the plan never names is a limit of zero: nothing left', () => {
    const saves = resolveFeature('saves', { catalog: CATALOG, product: { id: 'basic', features: {} }, account: {} });

    assert.strictEqual(saves.limit, 0);
    assert.strictEqual(saves.left, 0);
    assert.strictEqual(saves.day.left, 0);
  });

  test('resolveFeatures walks the catalog in ITS order, the row order every surface renders', () => {
    const rows = resolveFeatures({ catalog: CATALOG, product: PRODUCT, account: {}, now: IN_MARCH });

    assert.deepStrictEqual(rows.map((row) => row.id), ['saves', 'exports', 'support']);
  });

  test('the product of a plan is the one the config sells by that id, else the free one', () => {
    const free = { id: 'basic', features: { saves: 5 } };
    const products = [PRODUCT, free];

    assert.strictEqual(resolveProduct('premium', { products }), PRODUCT);
    assert.strictEqual(resolveProduct('old-gold', { products }), free);
    assert.strictEqual(resolveProduct(undefined, { products }), free);
    assert.deepStrictEqual(resolveProduct('premium', { products: undefined }), {});
  });

  test('nextReset names the UTC boundary each counter resets at', () => {
    const now = new Date('2026-10-19T03:00:00.000Z');

    assert.strictEqual(nextReset('day', now) instanceof Date, true, 'a Date, for the page to format locally');
    assert.strictEqual(nextReset('day', now).toISOString(), '2026-10-20T00:00:00.000Z', 'the next 00:00 UTC');
    assert.strictEqual(nextReset('month', now).toISOString(), '2026-11-01T00:00:00.000Z', 'the 1st of next month, 00:00 UTC');
  });
});

describe('a count belongs to the day and the month of its last use', () => {
  /** What a stored month and day of 5 reads as at `now`, beside `stored`: used, left and total, then the day's used. */
  function readAt(now, stored) {
    const account = { usage: { saves: { monthly: 5, daily: 5, total: 900, ...stored } } };
    const { used, left, total, day } = resolveFeature('saves', { catalog: CATALOG, product: PRODUCT, account, now });

    return [used, left, total, day.used];
  }

  test('one of last month reads as 0, month and day, and the whole limit is left', () => {
    assert.deepStrictEqual(readAt(IN_MARCH, { last: stamp('2026-02-20T12:00:00.000Z') }), [0, 100, 900, 0]);
  });

  test('one of yesterday keeps the month, and its day reads as 0', () => {
    assert.deepStrictEqual(readAt(IN_MARCH, { last: stamp('2026-03-09T23:59:59.000Z') }), [5, 95, 900, 0]);
    assert.deepStrictEqual(readAt(IN_MARCH, { daily: -1, last: stamp('2026-03-09T23:59:59.000Z') }), [5, 95, 900, 0], 'a day below 0 too');
  });

  test('one of today stands from its first second on', () => {
    assert.deepStrictEqual(readAt(IN_MARCH, { last: stamp('2026-03-10T00:00:00.000Z') }), [5, 95, 900, 5]);
  });

  test('one that says no date stands, the empty date of the schema included', () => {
    assert.deepStrictEqual(readAt(IN_MARCH, {}), [5, 95, 900, 5]);
    assert.deepStrictEqual(readAt(IN_MARCH, { last: { timestamp: '1970-01-01T00:00:00.000Z', timestampUNIX: 0 } }), [5, 95, 900, 5]);
  });

  for (const [where, TZ] of [['in Los Angeles', 'America/Los_Angeles'], ['at UTC+14', 'Pacific/Kiritimati']]) {
    test(`the last second of February is over at midnight UTC, on a machine ${where}`, (t) => {
      // The zone belongs to the whole process, so the case sets it and puts it back
      t.after(applyEnv({ TZ }));

      const atMidnight = new Date('2026-03-01T00:00:00.000Z');

      assert.deepStrictEqual(readAt(atMidnight, { last: stamp('2026-02-28T23:59:59.000Z') }), [0, 100, 900, 0]);
    });
  }
});
