/**
 * Test: `stamp`, the one `{ timestamp, timestampUNIX }` builder: the seeded personas,
 * the payments suites' seeded documents and the source's whole-second pairs are all
 * written through it.
 *
 * Both halves name the same whole second, so a reader comparing either one sees the
 * same moment.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { stamp } = require('../../dist/omega/libraries/stamp.js');

const PAIR = { timestamp: '2023-11-14T22:13:20.000Z', timestampUNIX: 1700000000 };

describe('stamp', () => {
  test('a UNIX second answers its ISO time and itself', () => {
    assert.deepStrictEqual(stamp(1700000000), PAIR);
  });

  test('no second given stamps the clock\'s current whole second', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1700000000500 });

    assert.deepStrictEqual(stamp(), PAIR, 'the half-second past is dropped from both halves');
  });
});
