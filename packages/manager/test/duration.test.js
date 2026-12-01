/**
 * The shared wall-clock formatter behind the manage walk's per-service lines
 * and the run summary's total.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { formatDuration } = require('../src/lib/duration.js');

describe('duration', () => {
  test('formatDuration: sub-second stays in milliseconds', () => {
    expect(formatDuration(0)).toBe('0ms');
    expect(formatDuration(340)).toBe('340ms');
    expect(formatDuration(999.4)).toBe('999ms');
  });

  test('formatDuration: seconds, minutes, hours', () => {
    expect(formatDuration(1000)).toBe('1s');
    expect(formatDuration(14_200)).toBe('14s');
    expect(formatDuration(94_000)).toBe('1m 34s');
    expect(formatDuration(3_600_000)).toBe('1h 0m 0s');
    expect(formatDuration(3_723_000)).toBe('1h 2m 3s');
  });
});
