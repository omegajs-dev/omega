/**
 * The rebuild timeouts every watch suite reads (the 30s solo floor), and that
 * the suites in test/commands/dev/watch/ run alone, in the kit's serial tail.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { BASE_REBUILD_TIMEOUT_MS, caseTimeoutMs, rebuildTimeoutMs } = require('../../lib/timeouts.js');

// An idle machine: the floor's assertion is about the floor, so the load measurement is pinned.
const IDLE = { load: 1, cpus: 10 };

// The DIRECTORY is the list: a suite is a watcher by living there, so a new
// watcher suite cannot join the folder and miss the timeout or the serial name.
const WATCH_DIR = path.join(__dirname, 'watch');
const WATCHERS = fs.readdirSync(WATCH_DIR).filter((file) => file.endsWith('.test.js'));

describe('watch-timeouts', () => {
  test('an idle machine keeps the tight solo timeout', () => {
    assert.strictEqual(rebuildTimeoutMs(IDLE), BASE_REBUILD_TIMEOUT_MS);
    assert.strictEqual(BASE_REBUILD_TIMEOUT_MS, 30000, 'the solo timeout is unchanged');
  });

  test('every watch suite reads the shared timeout and its case timeout, and keeps no constant of its own', () => {
    assert.ok(WATCHERS.length >= 3, 'the watcher folder still holds the rebuild-polling suites');

    for (const file of WATCHERS) {
      const source = fs.readFileSync(path.join(WATCH_DIR, file), 'utf8');
      assert.ok(source.includes("require('../../../lib/timeouts.js')"), `${file} reads the shared timeout`);
      assert.ok(!/REBUILD_TIMEOUT_MS\s*=\s*\d/.test(source), `${file} declares no timeout of its own`);
      assert.ok(/timeout:\s*caseTimeoutMs\(\)/.test(source), `${file} times its cases out at caseTimeoutMs()`);
    }
  });

  test('caseTimeoutMs clears the ceiling of a watch case\'s sequential waits', () => {
    assert.strictEqual(caseTimeoutMs(), 540000, '30s floor x 6 load factor x 3 waits');
  });

  test('the rebuild-polling suites run alone: each is named *.serial.test.js, the kit\'s serial tail', () => {
    // A watcher suite run beside other files is the flake back: sibling
    // processes churning temp trees is what starves its FSEvents stream.
    assert.ok(WATCHERS.length > 0, 'the watcher folder holds suites');
    const parallel = WATCHERS.filter((file) => !file.endsWith('.serial.test.js'));
    assert.deepStrictEqual(parallel, [], 'every suite in test/commands/dev/watch/ waits for the serial tail');
  });
});
