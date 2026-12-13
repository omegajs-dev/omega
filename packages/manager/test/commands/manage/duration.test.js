/**
 * The shared wall-clock formatter behind the manage walk's per-service lines
 * and the run summary's total.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { formatDuration } = require('../../../src/lib/duration.js');

describe('duration', () => {
  test('formatDuration: sub-second stays in milliseconds', () => {
    assert.strictEqual(formatDuration(0), '0ms');
    assert.strictEqual(formatDuration(340), '340ms');
    assert.strictEqual(formatDuration(999.4), '999ms');
  });

  test('formatDuration: seconds, minutes, hours', () => {
    assert.strictEqual(formatDuration(1000), '1s');
    assert.strictEqual(formatDuration(14_200), '14s');
    assert.strictEqual(formatDuration(94_000), '1m 34s');
    assert.strictEqual(formatDuration(3_600_000), '1h 0m 0s');
    assert.strictEqual(formatDuration(3_723_000), '1h 2m 3s');
  });
});
