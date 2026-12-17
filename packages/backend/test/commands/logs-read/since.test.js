/**
 * Test: `logs:read --since` reaches back by elapsed time, so the window is the
 * same on every machine.
 *
 * The machine's zone is set to one that changes its clocks inside the window,
 * where a wall-clock day is 23 hours long, and the clock is fixed there.
 * Run (from packages/backend): npm test -- test/commands/logs-read/since.test.js
 */
const LogsCommand = require('../../../dist/cli/commands/logs.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');

// Five in the morning in Los Angeles, the day its clocks went forward at two
const AFTER_THE_CHANGE = '2026-03-08T12:00:00.000Z';

describe('logs --since: the window is elapsed time, never wall-clock time', () => {
  for (const [since, expected] of [
    ['30m', '2026-03-08T11:30:00.000Z'],
    ['4h', '2026-03-08T08:00:00.000Z'],
    ['1d', '2026-03-07T12:00:00.000Z'],
    ['1w', '2026-03-01T12:00:00.000Z'],
  ]) {
    test(`--since ${since} reaches back exactly that long across a clock change`, (t) => {
      // The zone belongs to the whole process, so the case sets it and puts it back
      t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
      t.mock.timers.enable({ apis: ['Date'], now: Date.parse(AFTER_THE_CHANGE) });
      const command = new LogsCommand({ argv: { _: ['logs:read'] }, options: {} });

      assert.strictEqual(command.parseSince(since), expected);
    });
  }
});
