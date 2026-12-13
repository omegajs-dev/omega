/**
 * The watch lane's rebuild timeout. The rebuild-watching suites poll a built
 * artifact until the watcher rewrites it; a fixed ceiling passes alone and times
 * out under load, so the timeout is the solo floor times this machine's
 * measured contention.
 *
 * Both measurements are INJECTED here (`load`/`cpus`, and a virtual clock
 * through waitForRebuild's `now`/`sleep` seam): a suite proving how a timeout
 * behaves at 45 seconds on a 5×-oversubscribed machine must not spend 45
 * seconds proving it, nor itself fail when the machine is busy. Everything else
 * is real: the derivation, the poll loop, the assertion.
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

  // ─── The first-edit nudge ────────────────────────────────────────────────────
  // A fresh watch root's FSEvents stream can still be initializing when the first
  // edit lands, and that save is never replayed. The nudge re-fires the SAME save
  // until a build starts, so a rebuild that woke but served stale content still fails.
  test('a lost first edit is re-fired until the watcher wakes, then the nudging stops', { timeout: caseTimeoutMs() }, async () => {
    const clock = virtualClock();
    const builds = buildRecorder();
    let nudges = 0;
    let content = 'BEFORE';

    await waitForRebuild({
      read: () => content,
      pattern: /AFTER/,
      message: 'the re-fired edit lands',
      builds,
      nudge: () => {
        nudges += 1;
        // The second re-save is finally heard: the watcher wakes and rebuilds
        if (nudges === 2) {
          builds.onStart();
          builds.onFinish();
          content = 'AFTER';
        }
      },
      nudgeMs: 2000,
      load: 0,
      cpus: 8,
      now: clock.now,
      sleep: clock.sleep,
    });

    assert.strictEqual(nudges, 2, 'the edit was re-fired until delivery, never after');
  });

  test('a rebuild that woke but served stale content is never nudged: it fails as the staleness it is', { timeout: caseTimeoutMs() }, async () => {
    const clock = virtualClock();
    const builds = buildRecorder();
    let nudges = 0;
    let woken = false;

    await assert.rejects((() => waitForRebuild({
        read: () => 'BEFORE',
        pattern: /AFTER/,
        message: 'a stale rebuild must fail',
        builds,
        nudge: () => { nudges += 1; },
        nudgeMs: 2000,
        load: 0,
        cpus: 8,
        now: clock.now,
        sleep: async (ms) => {
          // The watcher woke on its own right away, and served stale bytes
          if (!woken) {
            woken = true;
            builds.onStart();
            builds.onFinish();
          }
          await clock.sleep(ms);
        },
      }))(), { message: /a stale rebuild must fail/ });

    assert.strictEqual(nudges, 0, 'a woken watcher is never re-nudged: the failure stays a staleness failure');
  });
});
