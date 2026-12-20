/**
 * The one check on a campaign's recurrence (`libraries/email/constants.js`): the
 * routes refuse what it names, and getNextOccurrence() throws it rather than step
 * toward a weekday that never comes.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { getNextOccurrence, checkRecurrence } = require('../../../dist/omega/libraries/email/constants.js');

const SEND_AT = Date.UTC(2026, 11, 10, 10) / 1000;
const MONTHLY_WEEKDAY = { pattern: 'monthly-weekday', nth: 2, day: 3, hour: 17, minute: 30 };

describe('getNextOccurrence(): the Nth weekday of the next month', () => {
  test('lands on the weekday, Sunday included', () => {
    const next = (recurrence) => new Date(getNextOccurrence(SEND_AT, { ...MONTHLY_WEEKDAY, ...recurrence }) * 1000).toISOString();

    assert.strictEqual(next({}), '2027-01-13T17:30:00.000Z', 'the 2nd Wednesday');
    assert.strictEqual(next({ day: 0, nth: 1 }), '2027-01-03T17:30:00.000Z', 'the 1st Sunday');
  });

  test('a day that is no weekday is a coded 400 naming it, never an endless loop', () => {
    for (const [day, named] of [[undefined, 'undefined'], [null, 'null'], [15, '15'], [-1, '-1'], [1.5, '1.5'], ['3', '"3"']]) {
      assert.throws(() => getNextOccurrence(SEND_AT, { ...MONTHLY_WEEKDAY, day }), {
        code: 400,
        message: `Campaign field "recurrence.day" must be a whole number from 0 to 6 (0 is Sunday), got ${named}`,
      });
    }
  });
});

describe('checkRecurrence(): what a campaign route stores', () => {
  test('every pattern passes, a day or hour asked only of monthly-weekday', () => {
    for (const pattern of ['daily', 'weekly', 'monthly', 'quarterly', 'yearly']) {
      assert.doesNotThrow(() => checkRecurrence({ pattern }), pattern);
    }

    assert.doesNotThrow(() => checkRecurrence({ ...MONTHLY_WEEKDAY, day: 0, hour: 0 }));
    assert.doesNotThrow(() => checkRecurrence({ ...MONTHLY_WEEKDAY, day: 6, hour: 23 }));
  });

  test('a fault is a coded 400 naming its field', () => {
    for (const [recurrence, field] of [
      [{}, 'recurrence.pattern'],
      [{ pattern: 'fortnightly' }, 'recurrence.pattern'],
      [{ ...MONTHLY_WEEKDAY, day: 7 }, 'recurrence.day'],
      [{ ...MONTHLY_WEEKDAY, hour: undefined }, 'recurrence.hour'],
      [{ ...MONTHLY_WEEKDAY, hour: 24 }, 'recurrence.hour'],
    ]) {
      assert.throws(() => checkRecurrence(recurrence), (e) => e.code === 400 && e.message.includes(field), JSON.stringify(recurrence));
    }
  });
});
