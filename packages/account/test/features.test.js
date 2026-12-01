/**
 * Unit tests for the features contract
 * ([#647](https://github.com/Omega-JS-Stack/omega/issues/647)) — the shared
 * derivation the backend's gate and the browser's account page BOTH read, so
 * the number that refuses a request and the number a usage card draws can never
 * be two different numbers.
 *
 * The promises:
 *  - a `usage` block is what meters a feature; everything else is a perk;
 *  - pacing by day is the DEFAULT, `pace: false` opts out, and the day's share
 *    is the month limit spread over the days of THIS month;
 *  - a per-user override wins over the plan's number, and the day share
 *    derives from the effective number, not the plan's;
 *  - -1 is unlimited all the way through: limit, day share, and what is left.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const {
  isCountedFeature,
  isPacedFeature,
  featureMirrors,
  dayShare,
  daysInMonth,
  resolveFeature,
  resolveFeatures,
  nextReset,
} = require('../src/index.js');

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
    expect(isCountedFeature(CATALOG.saves)).toBe(true);
    expect(isCountedFeature(CATALOG.exports)).toBe(true);
    expect(isCountedFeature(CATALOG.support)).toBe(false);
    expect(isCountedFeature(undefined)).toBe(false);
  });

  test('pacing by day is the default; pace: false opts out', () => {
    expect(isPacedFeature(CATALOG.saves), 'no pace named → paced').toBe(true);
    expect(isPacedFeature(CATALOG.exports), 'pace: false → a plain monthly counter').toBe(false);
    expect(isPacedFeature(CATALOG.support), 'a perk is never paced').toBe(false);
  });

  test('mirrors come from the catalog, never the call site', () => {
    expect(featureMirrors(CATALOG.saves)).toStrictEqual(['teams']);
    expect(featureMirrors(CATALOG.exports)).toStrictEqual([]);
    expect(featureMirrors(CATALOG.support)).toStrictEqual([]);
  });

  test('the day share is the month limit spread over the days of THIS month', () => {
    expect(daysInMonth(IN_MARCH)).toBe(31);
    expect(dayShare(100, IN_MARCH), 'ceil(100/31)').toBe(4);
    expect(dayShare(10, IN_MARCH), 'a small quota still allows one a day').toBe(1);
    expect(dayShare(100, new Date('2026-02-10T12:00:00.000Z')), 'ceil(100/28)').toBe(4);
    expect(dayShare(-1, IN_MARCH), 'unlimited stays unlimited').toBe(-1);
    expect(dayShare(0, IN_MARCH), 'nothing stays nothing').toBe(0);
  });

  test('a counted feature resolves the plan number, the day share, and both counters', () => {
    const account = { usage: { saves: { monthly: 30, daily: 2, total: 900 } } };
    const saves = resolveFeature('saves', { catalog: CATALOG, product: PRODUCT, account, now: IN_MARCH });

    expect(saves.name).toBe('Saves');
    expect(saves.icon).toBe('feather');
    expect(saves.counted).toBe(true);
    expect(saves.limit).toBe(100);
    expect(saves.used).toBe(30);
    expect(saves.left).toBe(70);
    expect(saves.total).toBe(900);
    expect(saves.day).toStrictEqual({ limit: 4, used: 2, left: 2 });
  });

  test('an unpaced counted feature has no day cap at all', () => {
    const exports_ = resolveFeature('exports', {
      catalog: CATALOG,
      product: PRODUCT,
      account: { usage: { exports: { monthly: 5, daily: 5 } } },
      now: IN_MARCH,
    });

    expect(exports_.limit).toBe(20);
    expect(exports_.day.limit, 'pace: false → the day never refuses').toBe(-1);
    expect(exports_.day.left).toBe(-1);
  });

  test('a per-user override wins over the plan, and the day share follows it', () => {
    const account = {
      usage: {
        saves: { monthly: 120, daily: 0 },
        overrides: { saves: 300 },
      },
    };
    const saves = resolveFeature('saves', { catalog: CATALOG, product: PRODUCT, account, now: IN_MARCH });

    expect(saves.planLimit, 'the plan still says what the plan says').toBe(100);
    expect(saves.override).toBe(300);
    expect(saves.limit, 'the override is the number that counts').toBe(300);
    expect(saves.left).toBe(180);
    expect(saves.day.limit, 'ceil(300/31) — derived from the EFFECTIVE number').toBe(10);
  });

  test('unlimited is -1 all the way through', () => {
    const unlimited = resolveFeature('saves', {
      catalog: CATALOG,
      product: { id: 'pro', features: { saves: -1 } },
      account: { usage: { saves: { monthly: 5000, daily: 400 } } },
      now: IN_MARCH,
    });

    expect(unlimited.limit).toBe(-1);
    expect(unlimited.left).toBe(-1);
    expect(unlimited.day).toStrictEqual({ limit: -1, used: 400, left: -1 });
  });

  test('a perk carries the product value and no counters', () => {
    const support = resolveFeature('support', { catalog: CATALOG, product: PRODUCT, account: {} });

    expect(support.counted).toBe(false);
    expect(support.value).toBe(true);
    expect(support.limit).toBe(0);
    expect(support.day.limit).toBe(-1);
  });

  test('a feature the plan never names is a limit of zero — nothing left', () => {
    const saves = resolveFeature('saves', { catalog: CATALOG, product: { id: 'basic', features: {} }, account: {} });

    expect(saves.limit).toBe(0);
    expect(saves.left).toBe(0);
    expect(saves.day.left).toBe(0);
  });

  test('resolveFeatures walks the catalog in ITS order — the row order every surface renders', () => {
    const rows = resolveFeatures({ catalog: CATALOG, product: PRODUCT, account: {}, now: IN_MARCH });

    expect(rows.map((row) => row.id)).toStrictEqual(['saves', 'exports', 'support']);
  });

  test('#833: nextReset names the UTC boundary each counter resets at', () => {
    const now = new Date('2026-10-19T03:00:00.000Z');

    expect(nextReset('day', now) instanceof Date, 'a Date, for the page to format locally').toBe(true);
    expect(nextReset('day', now).toISOString(), 'the next 00:00 UTC').toBe('2026-10-20T00:00:00.000Z');
    expect(nextReset('month', now).toISOString(), 'the 1st of next month, 00:00 UTC').toBe('2026-11-01T00:00:00.000Z');
  });
});
