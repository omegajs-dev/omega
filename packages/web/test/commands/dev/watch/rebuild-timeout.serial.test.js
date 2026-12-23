/**
 * The watch lane's rebuild timeout, and the save it makes again. The rebuild-watching
 * suites poll a built artifact until the watcher rewrites it; a fixed ceiling passes
 * alone and times out under load, so the timeout is the solo floor times this
 * machine's measured contention.
 *
 * Every wait runs on a virtual clock, through the `now`/`sleep` seam of waitForRebuild
 * and saveUntilHeard: a case about 45 seconds must not take 45 seconds. A case about
 * one load hands it in (`load`/`cpus`), so a busy machine never fails it; the rest read
 * this machine's own load and hold at any. The poll loops and the derivation are real.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const {
  BASE_REBUILD_TIMEOUT_MS,
  MAX_LOAD_FACTOR,
  buildRecorder,
  caseTimeoutMs,
  loadFactor,
  rebuildTimeoutMs,
  saveUntilHeard,
  waitForRebuild,
} = require('../../../lib/timeouts.js');

// A machine carrying five times its own cores: a second suite, another worker, a
// brand stack.
const LOADED = { load: 50, cpus: 10 };

// When the stubbed rebuild lands: past an idle machine's floor, inside the
// timeout that contention derives (30000 × 5 = 150000).
const SLOW_REBUILD_MS = 45000;

/** A clock that only moves when the waiter sleeps. */
function virtualClock() {
  let elapsed = 0;

  return {
    now: () => elapsed,
    sleep: async (ms) => { elapsed += ms; },
  };
}

/** A rebuild that lands at `landsAtMs` on the given clock — or never. */
function stubRebuild(clock, landsAtMs) {
  return () => (landsAtMs !== null && clock.now() >= landsAtMs ? 'data-layout="AFTER"' : 'data-layout="BEFORE"');
}

describe('rebuild-timeout', () => {
  test('a rebuild slower than the floor lands on a machine that is measurably busy', { timeout: caseTimeoutMs() }, async () => {
    const clock = virtualClock();

    await waitForRebuild({
      read: stubRebuild(clock, SLOW_REBUILD_MS),
      pattern: /data-layout="AFTER"/,
      message: 'the rebuild serves the edit',
      ...LOADED,
      now: clock.now,
      sleep: clock.sleep,
    });

    assert.ok(clock.now() >= SLOW_REBUILD_MS, 'the wait really did run past the floor');
    assert.strictEqual(rebuildTimeoutMs(LOADED), 5 * BASE_REBUILD_TIMEOUT_MS, 'a 5×-oversubscribed machine buys the watcher 5× the room');
  });

  test('the same rebuild fails on an idle machine, which gets the floor alone', { timeout: caseTimeoutMs() }, async () => {
    const clock = virtualClock();

    // An idle machine gets the floor, and nothing else.
    await assert.rejects((() => waitForRebuild({
        read: stubRebuild(clock, SLOW_REBUILD_MS),
        pattern: /data-layout="AFTER"/,
        message: 'the rebuild serves the edit',
        load: 1,
        cpus: 10,
        now: clock.now,
        sleep: clock.sleep,
      }))(), { message: /no rebuild carried it in 30000ms/ }, 'a 45s rebuild against a 30s floor is a failure');

    assert.ok(clock.now() < SLOW_REBUILD_MS, 'it gave up before the rebuild it was waiting for landed');
  });

  test('a genuine hang still fails, naming the elapsed time and the last rebuild event', { timeout: caseTimeoutMs() }, async () => {
    const clock = virtualClock();
    const builds = buildRecorder();

    // The watcher woke, built twice, and then stopped producing the edit: the
    // failure has to be able to say that.
    builds.onStart();
    builds.onFinish();
    builds.onStart();
    builds.onFinish();

    const failure = await waitForRebuild({
      read: stubRebuild(clock, null),
      pattern: /data-layout="AFTER"/,
      message: 'the rebuild serves the edit',
      builds,
      ...LOADED,
      now: clock.now,
      sleep: clock.sleep,
    }).then(() => null, (error) => error);

    assert.ok(failure, 'a rebuild that never lands must still fail: a derived timeout is not an absent one');
    assert.match(failure.message, /no rebuild carried it in 150000ms/, 'the failure names the elapsed time');
    assert.match(failure.message, /\(timeout 150000ms = 30000ms floor × 5\.00 load factor\)/, 'and how that timeout was derived');
    assert.match(failure.message, /last rebuild event: build #2 finished/, 'and the last rebuild event seen, which says the watcher was alive but never produced the edit');
  });

  test('a watcher that never woke reads differently from one that kept rebuilding', { timeout: caseTimeoutMs() }, async () => {
    const clock = virtualClock();

    const failure = await waitForRebuild({
      read: stubRebuild(clock, null),
      pattern: /data-layout="AFTER"/,
      message: 'the rebuild serves the edit',
      builds: buildRecorder(),
      ...LOADED,
      now: clock.now,
      sleep: clock.sleep,
    }).then(() => null, (error) => error);

    assert.match(failure.message, /no build event was seen at all \u2014 the watcher never woke/, 'the two failures a flake investigation has to tell apart must not print the same line');
  });

  test('the timeout is the floor on an idle machine and capped on a wedged one', { timeout: caseTimeoutMs() }, () => {
    assert.strictEqual(rebuildTimeoutMs({ load: 0.5, cpus: 10 }), BASE_REBUILD_TIMEOUT_MS, 'an idle machine is the solo floor: an unchanged solo run');
    assert.strictEqual(rebuildTimeoutMs({ load: 10, cpus: 10 }), BASE_REBUILD_TIMEOUT_MS, 'a fully-but-not-over-subscribed machine buys nothing either');
    assert.strictEqual(loadFactor({ load: 500, cpus: 10 }), MAX_LOAD_FACTOR, 'a wedged machine is capped: a hang must still reach a verdict');
  });

  test('the real machine is measured, not assumed', { timeout: caseTimeoutMs() }, () => {
    // No load injection: the defaults must read this machine, and the floor holds
    // whatever it says.
    assert.ok(loadFactor() >= 1 && loadFactor() <= MAX_LOAD_FACTOR, 'the live factor is inside its own bounds');
    assert.ok(rebuildTimeoutMs() >= BASE_REBUILD_TIMEOUT_MS, 'and never buys less than the solo floor');
  });

  // ─── The save made again ─────────────────────────────────────────────────────
  // The platform loses some saves for good, so one nothing was heard of is made again. One that was
  // heard never is: a rebuild that then serves stale content must fail as the staleness it is.
  test('a save the watch never heard is made again until it is heard', { timeout: caseTimeoutMs() }, async () => {
    const clock = virtualClock();
    let saves = 0;

    await saveUntilHeard({
      save: () => { saves += 1; },
      heard: () => saves === 3,
      message: 'the save lands',
      now: clock.now,
      sleep: clock.sleep,
    });

    assert.strictEqual(saves, 3, 'it was made again until it was heard, and no more');
  });

  test('a save heard late is never made again', { timeout: caseTimeoutMs() }, async () => {
    const clock = virtualClock();
    let saves = 0;

    // Heard a second in, short of the gap between two saves
    await saveUntilHeard({
      save: () => { saves += 1; },
      heard: () => clock.now() >= 1000,
      message: 'the save lands',
      now: clock.now,
      sleep: clock.sleep,
    });

    assert.strictEqual(saves, 1);
  });
});
