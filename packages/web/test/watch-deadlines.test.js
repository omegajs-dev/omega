/**
 * The rebuild deadlines every watch suite reads (the 30s solo floor and the lane
 * multiplier), and that the suites in test/watch/ run alone, in the kit's serial tail.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { BASE_REBUILD_DEADLINE_MS, caseTimeoutMs, deadlineScale, rebuildDeadlineMs } = require('./lib/deadlines.js');

// An idle machine: the knob's assertions are about the knob, so the OTHER
// measurement is pinned.
const IDLE = { load: 1, cpus: 10 };

// The DIRECTORY is the list: a suite is a watcher by living there, so a new
// watcher suite cannot join the folder and miss the deadline or the serial name.
const WATCH_DIR = path.join(__dirname, 'watch');
const WATCHERS = fs.readdirSync(WATCH_DIR).filter((file) => file.endsWith('.test.js'));

describe('watch-deadlines', () => {
  test('the scale defaults to 1, so a solo run keeps the tight deadline', () => {
    assert.strictEqual(deadlineScale({}), 1, 'unset means solo');
    assert.strictEqual(deadlineScale({ OMEGA_TEST_DEADLINE_SCALE: '' }), 1, 'an empty value is unset');
    assert.strictEqual(rebuildDeadlineMs({ ...IDLE, env: {} }), BASE_REBUILD_DEADLINE_MS);
    assert.strictEqual(BASE_REBUILD_DEADLINE_MS, 30000, 'the solo deadline is unchanged');
  });

  test('the lane multiplier scales every watch deadline', () => {
    assert.strictEqual(deadlineScale({ OMEGA_TEST_DEADLINE_SCALE: '3' }), 3);
    assert.strictEqual(rebuildDeadlineMs({ ...IDLE, env: { OMEGA_TEST_DEADLINE_SCALE: '3' } }), 90000, 'the full-suite deadline');
    assert.strictEqual(rebuildDeadlineMs({ ...IDLE, env: { OMEGA_TEST_DEADLINE_SCALE: '1.5' } }), 45000, 'fractional scales are honoured');
  });

  test('a junk multiplier fails loudly instead of silently running unscaled', () => {
    for (const value of ['later', '0', '-2', 'NaN']) {
      assert.throws(() => deadlineScale({ OMEGA_TEST_DEADLINE_SCALE: value }), /OMEGA_TEST_DEADLINE_SCALE/, `"${value}" is not a multiplier`);
    }
  });

  test('every watch suite reads the knob and its case timeout, and keeps no constant of its own', () => {
    assert.ok(WATCHERS.length >= 3, 'the watcher folder still holds the rebuild-polling suites');

    for (const file of WATCHERS) {
      const source = fs.readFileSync(path.join(WATCH_DIR, file), 'utf8');
      assert.ok(source.includes("require('../lib/deadlines.js')"), `${file} reads the shared deadline`);
      assert.ok(!/REBUILD_DEADLINE_MS\s*=\s*\d/.test(source), `${file} declares no deadline of its own`);
      assert.ok(/timeout:\s*caseTimeoutMs\(\)/.test(source), `${file} times its cases out at caseTimeoutMs()`);
    }
  });

  test('caseTimeoutMs clears the ceiling of a watch case\'s sequential waits', () => {
    assert.strictEqual(caseTimeoutMs({ env: {} }), 540000, 'solo: 30s floor x 6 load factor x 3 waits');
    assert.strictEqual(caseTimeoutMs({ env: { OMEGA_TEST_DEADLINE_SCALE: '3' } }), 1620000, 'the root lane triples it');
  });

  test('the rebuild-polling suites run alone: each is named *.serial.test.js, the kit\'s serial tail', () => {
    // A watcher suite run beside other files is the flake back: sibling
    // processes churning temp trees is what starves its FSEvents stream.
    assert.ok(WATCHERS.length > 0, 'the watcher folder holds suites');
    const parallel = WATCHERS.filter((file) => !file.endsWith('.serial.test.js'));
    assert.deepStrictEqual(parallel, [], 'every suite in test/watch/ waits for the serial tail');
  });
});
