/**
 * providers/payment-cadences.test.js: the one lookup of a cadence's billing unit
 * and length, PayPal's upper-case name for that unit both ways, the one UTC step
 * that moves a date by billing units, and what a cadence's price is worth a month.
 *
 * This file runs under a zone far from UTC, with a daylight saving change, so a
 * local-time setter would land on another instant than the UTC one asserted here.
 */

const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/devkit/test');
const { intervalFor, cadenceFor, daysFor, addInterval, paypalIntervalFor, intervalFromPaypal } = require('../../src/index.js');
const { pricePerMonth, annualSavingsPercent } = require('../../src/payment-cadences.js');

// For the whole file: the process sits in Los Angeles, so a local setter shows.
applyEnv({ TZ: 'America/Los_Angeles' });

describe('payment-cadences', () => {
  test('each cadence names its billing unit and its length in days', () => {
    assert.deepStrictEqual(
      ['daily', 'weekly', 'monthly', 'annually'].map((cadence) => [intervalFor(cadence), daysFor(cadence)]),
      [['day', 1], ['week', 7], ['month', 30], ['year', 365]],
    );
  });

  test('an unknown cadence throws instead of billing monthly', () => {
    for (const cadence of ['fortnightly', 'once', undefined, 'constructor']) {
      assert.throws(() => intervalFor(cadence), { message: `Unknown cadence "${cadence}"` });
      assert.throws(() => daysFor(cadence), { message: `Unknown cadence "${cadence}"` });
      assert.throws(() => paypalIntervalFor(cadence), { message: `Unknown cadence "${cadence}"` });
    }
  });

  test('a price on a cadence the list lacks has no price per month: it throws', () => {
    for (const cadence of ['fortnightly', undefined, 'constructor']) {
      assert.throws(() => pricePerMonth(9000, cadence), { message: `Unknown cadence "${cadence}"` });
    }
  });

  test('a yearly price per month is its real twelfth, rounded up to the smallest unit, never down', () => {
    assert.deepStrictEqual([9000, 12000, 79000, 7900, 9999].map((unitAmount) => pricePerMonth(unitAmount, 'annually')), [750, 1000, 6584, 659, 834]);
  });

  test('a price on a shorter cadence is worth what its month costs', () => {
    assert.deepStrictEqual([pricePerMonth(999, 'monthly'), pricePerMonth(300, 'weekly'), pricePerMonth(100, 'daily')], [999, 1200, 3000]);
  });

  test('a year saves what it takes off twelve months, in whole per cent, and nothing where it takes nothing off or one of the two is not sold', () => {
    const saved = [
      { monthly: 999, annually: 9999 }, { monthly: 1000, annually: 9000 }, { monthly: 1000, annually: 12000 },
      { monthly: 1000 }, { annually: 9000 }, { monthly: 0, annually: 9000 }, undefined,
    ].map((unitAmount) => annualSavingsPercent(unitAmount));

    assert.deepStrictEqual(saved, [17, 25, 0, 0, 0, 0, 0]);
  });

  test('every unit a cadence renews on steps a date and reads back from its PayPal name', () => {
    const start = new Date('2026-05-10T12:00:00.000Z');

    for (const cadence of ['daily', 'weekly', 'monthly', 'annually']) {
      const unit = intervalFor(cadence);

      assert.ok(addInterval(start, unit) > start, `${unit} moves the date forward`);
      assert.strictEqual(intervalFromPaypal(unit.toUpperCase()), unit);
    }
  });

  test('addInterval moves a date by each unit, in UTC', () => {
    const start = '2026-05-10T12:00:00.000Z';
    const moved = (unit, count) => addInterval(start, unit, count).toISOString();

    assert.strictEqual(moved('day'), '2026-05-11T12:00:00.000Z');
    assert.strictEqual(moved('week'), '2026-05-17T12:00:00.000Z');
    assert.strictEqual(moved('month'), '2026-06-10T12:00:00.000Z');
    assert.strictEqual(moved('year'), '2027-05-10T12:00:00.000Z');
    assert.strictEqual(moved('month', 3), '2026-08-10T12:00:00.000Z');
  });

  test('a month past a short month rolls over', () => {
    assert.strictEqual(addInterval('2026-01-31T00:00:00.000Z', 'month').toISOString(), '2026-03-03T00:00:00.000Z');
    assert.strictEqual(addInterval('2028-01-31T00:00:00.000Z', 'month').toISOString(), '2028-03-02T00:00:00.000Z');
  });

  test('a negative count moves back', () => {
    assert.strictEqual(addInterval('2026-12-17T08:00:00.000Z', 'year', -1).toISOString(), '2025-12-17T08:00:00.000Z');
    assert.strictEqual(addInterval('2026-03-01T00:00:00.000Z', 'day', -1).toISOString(), '2026-02-28T00:00:00.000Z');
  });

  test('across a daylight saving change the instant is the UTC one, never an hour off', () => {
    // Each step crosses a Los Angeles clock change: spring forward, then fall back
    assert.strictEqual(addInterval('2026-03-07T10:00:00.000Z', 'day').toISOString(), '2026-03-08T10:00:00.000Z');
    assert.strictEqual(addInterval('2026-02-20T10:00:00.000Z', 'month').toISOString(), '2026-03-20T10:00:00.000Z');
    assert.strictEqual(addInterval('2026-10-28T10:00:00.000Z', 'week').toISOString(), '2026-11-04T10:00:00.000Z');
  });

  test('the UTC date decides the step where the local date is the day before', () => {
    // 03:00 UTC on Mar 1 is still Feb 28 in Los Angeles: a local step would end on Mar 28
    assert.strictEqual(addInterval('2026-03-01T03:00:00.000Z', 'month').toISOString(), '2026-04-01T03:00:00.000Z');
  });

  test('addInterval returns a new Date and leaves its input as it was', () => {
    const start = new Date('2026-05-10T12:00:00.000Z');
    const moved = addInterval(start, 'day');

    assert.notStrictEqual(moved, start);
    assert.strictEqual(start.toISOString(), '2026-05-10T12:00:00.000Z');
  });

  test('an unknown unit throws', () => {
    for (const unit of ['DAY', 'quarter', undefined, 'constructor', 'toString']) {
      assert.throws(() => addInterval('2026-05-10T12:00:00.000Z', unit), { message: `Unknown billing unit "${unit}"` });
    }
  });

  test('each cadence names its PayPal unit, and each PayPal unit reads back as ours', () => {
    assert.deepStrictEqual(['daily', 'weekly', 'monthly', 'annually'].map((cadence) => paypalIntervalFor(cadence)), ['DAY', 'WEEK', 'MONTH', 'YEAR']);
    assert.deepStrictEqual(['DAY', 'WEEK', 'MONTH', 'YEAR'].map((unit) => intervalFromPaypal(unit)), ['day', 'week', 'month', 'year']);
  });

  test('a PayPal unit we do not know throws', () => {
    for (const unit of ['FORTNIGHT', 'month', undefined, 'constructor', 'toString']) {
      assert.throws(() => intervalFromPaypal(unit), { message: `Unknown billing unit "${unit}"` });
    }
  });

  test('each billing unit reads back as the cadence it renews on', () => {
    assert.deepStrictEqual(['day', 'week', 'month', 'year'].map((unit) => cadenceFor(unit)), ['daily', 'weekly', 'monthly', 'annually']);
  });

  test('a billing unit we do not know throws, case and all', () => {
    for (const unit of ['fortnight', 'MONTH', 'Month', undefined, 'constructor', 'toString']) {
      assert.throws(() => cadenceFor(unit), { message: `Unknown billing unit "${unit}"` });
    }
  });
});
