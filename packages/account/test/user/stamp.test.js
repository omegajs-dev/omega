/**
 * Test: `stamp`, the one `{ timestamp, timestampUNIX }` builder every stored date is
 * written through, on every surface.
 *
 * Both halves name the same whole second, so a reader comparing either one sees the
 * same moment, and a moment it cannot read is refused, never read as now.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { stamp } = require('../../src/stamp.js');

const PAIR = { timestamp: '2023-11-14T22:13:20.000Z', timestampUNIX: 1700000000 };

describe('stamp', () => {
  for (const [name, moment] of [
    ['a UNIX second', 1700000000],
    ['a Date', new Date(1700000000900)],
    ['an ISO text', '2023-11-14T22:13:20.900Z'],
    ['an ISO text with an offset', '2023-11-14T23:13:20.900+01:00'],
  ]) {
    test(`${name} answers the pair of its whole second, rounded down`, () => {
      assert.deepStrictEqual(stamp(moment), PAIR);
    });
  }

  test('a date with no time is midnight UTC', () => {
    assert.deepStrictEqual(stamp('2023-11-14'), { timestamp: '2023-11-14T00:00:00.000Z', timestampUNIX: 1699920000 });
  });

  test('zero is the epoch, never now', () => {
    assert.deepStrictEqual(stamp(0), { timestamp: '1970-01-01T00:00:00.000Z', timestampUNIX: 0 });
  });

  test('no moment given is the clock\'s current whole second', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1700000000500 });

    assert.deepStrictEqual(stamp(), PAIR);
  });

  for (const [moment, named] of [
    [null, 'null'],
    [undefined, 'undefined'],
    [NaN, 'NaN'],
    ['soon', 'soon'],
    ['', ''],
    ['1700000000', '1700000000'],
    ['2023-11-14T22:13:20', '2023-11-14T22:13:20'],
    [new Date('soon'), 'Invalid Date'],
    [8.64e12 + 1, '8640000000001'],
  ]) {
    test(`an unreadable moment throws, naming it: ${JSON.stringify(named)}`, () => {
      assert.throws(() => stamp(moment), { message: `stamp: unreadable moment ${named}` });
    });
  }
});
