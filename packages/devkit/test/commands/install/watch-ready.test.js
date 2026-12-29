// Unit tests for the monorepo watch's readiness gate (src/local.js).
//
// The tracker is pure (lines in, verdict out), so it is fed the REAL lines
// scripts/watch-all.js prints (copied from .temp/logs/watch-all.log). The
// monorepo's own watch is never started: the exit case runs a real `npm start`
// in a scratch root, and the timeout path belongs to a boot, not to a unit lane.

const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree, ownEnv } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { setTimeout: delay } = require('node:timers/promises');

const local = require('../../../src/local');

const ROSTER = 'Watching 6 packages (src→dist): backend, client, desktop, extension, manager, web';
const SHARED_ROSTER = 'Watching 6 shared packages (change → re-prepare all): devkit, config, account, template-kit, analytics, monitoring';

/** The line a package prints once its first src→dist pass has landed. */
const readyLine = (name) => `[${name.padEnd(9)}] [17:47:26] 'prepare-package': Ready for changes!`;

// ─── The ALREADY-RUNNING watch's gate ─────────────────────────────────
// A boot that reuses a running watch has no child stdout, so the same tracker is fed
// the watch's tee'd log. Everything below is files on disk: no watch is started and
// nothing is signalled (a probe's signal 0 delivers nothing).

/** A temp monorepo root, optionally carrying the log a running watch tees. */
function stageWatchRoot(log) {
  const root = mkTmp('omega-watch-log-');
  if (log) {
    jetpack.write(path.join(root, ...local.WATCH_LOG.split(path.sep)), log);
  }
  return root;
}

/** The log watch-all writes: its pid header, the roster, then ready lines. */
function watchLog({ pid, packages, reported }) {
  return `${[
    `# omega log — ${new Date().toISOString()} — pid=${pid}`,
    `Watching ${packages.length} packages (src→dist): ${packages.join(', ')}`,
    ...reported.map(readyLine),
  ].join('\n')}\n`;
}

/** A pid nothing owns — probed, never guessed (ESRCH only; EPERM is alive). */
function deadPid() {
  for (let pid = 90000; pid < 99999; pid++) {
    try {
      process.kill(pid, 0);
    } catch (e) {
      if (e.code === 'ESRCH') {
        return pid;
      }
    }
  }
  throw new Error('every probed pid is taken — this machine is busier than any test expects');
}

/** This watch's verdict on <root>'s log when it comes with no turn of the event loop, else `waiting`. */
function answeredAtOnce(root) {
  return Promise.race([
    local.awaitRunningWatchReady({ monorepoRoot: root, pid: process.pid }),
    new Promise((resolve) => setImmediate(resolve, 'waiting')),
  ]);
}

/** A monorepo root whose `npm start` is a watch that finds another one running, says so and ends. */
function rootWithWatch() {
  return writeTree({
    'package.json': JSON.stringify({ name: 'fixture-monorepo', private: true, scripts: { start: 'node start.js' } }),
    'start.js': 'console.log("Watch already running: nothing to do");\n',
  }, 'omega-watch-ready-');
}

// The timeout a propagation pass has to raise or clear its marker.
const PASS_TIMEOUT = 2000;

describe('watch-ready', () => {
  test('the roster line sets the count, and the tracker holds until every package reports', () => {
    const tracker = local.createWatchReadyTracker();

    tracker.push(ROSTER);
    tracker.push(SHARED_ROSTER);
    assert.strictEqual(tracker.isReady(), false);
    // The shared-package watch prints its own roster and never a ready line, so
    // only the src→dist roster may set the count.
    assert.deepStrictEqual(tracker.pending(), ['backend', 'client', 'desktop', 'extension', 'manager', 'web']);

    for (const name of ['backend', 'client', 'desktop', 'extension', 'manager']) {
      tracker.push(readyLine(name));
      assert.strictEqual(tracker.isReady(), false);
    }

    tracker.push(readyLine('web'));
    assert.strictEqual(tracker.isReady(), true);
  });

  test('a package repeating its ready line never counts twice', () => {
    const tracker = local.createWatchReadyTracker();
    tracker.push(ROSTER);

    for (let i = 0; i < 6; i++) {
      tracker.push(readyLine('backend'));
    }
    assert.strictEqual(tracker.isReady(), false);
    assert.deepStrictEqual(tracker.pending(), ['client', 'desktop', 'extension', 'manager', 'web']);
  });

  test('pending() names the stragglers the timeout warning has to report', () => {
    const tracker = local.createWatchReadyTracker();
    tracker.push(ROSTER);
    ['backend', 'client', 'desktop', 'manager'].forEach((name) => tracker.push(readyLine(name)));

    assert.deepStrictEqual(tracker.pending(), ['extension', 'web']);
  });

  test('no roster line means no verdict — the wait falls through to the timeout', () => {
    const tracker = local.createWatchReadyTracker();
    ['backend', 'client', 'desktop', 'extension', 'manager', 'web'].forEach((name) => tracker.push(readyLine(name)));

    assert.strictEqual(tracker.isReady(), false);
    assert.deepStrictEqual(tracker.pending(), []);
  });

  test('the watch\'s ordinary prepare chatter moves nothing', () => {
    const tracker = local.createWatchReadyTracker();
    tracker.push(ROSTER);
    tracker.push('[backend  ] > @omega.js/backend@0.1.0 prepare:watch');
    tracker.push("[backend  ] [17:47:26] 'prepare-package': Running initial prepare...");
    tracker.push("[backend  ] [17:47:26] 'prepare-package': Starting (copy mode)...");

    assert.strictEqual(tracker.isReady(), false);
    assert.strictEqual(tracker.pending().length, 6);
  });

  test('a long-idle watch answers from its log at once — no boot pays for a settled watch', async () => {
    const root = stageWatchRoot(watchLog({ pid: process.pid, packages: ['backend', 'web'], reported: ['backend', 'web'] }));

    assert.strictEqual(await answeredAtOnce(root), 'ready', 'the verdict comes off the log already on disk, not off a poll');
  });

  test('the gate holds while a package is still preparing, and settles when its ready line lands', async () => {
    const root = stageWatchRoot(watchLog({ pid: process.pid, packages: ['backend', 'web'], reported: ['backend'] }));
    const logPath = path.join(root, ...local.WATCH_LOG.split(path.sep));

    let outcome = null;
    const ready = local.awaitRunningWatchReady({ monorepoRoot: root, pid: process.pid }).then((result) => { outcome = result; });

    await delay(300);
    assert.strictEqual(outcome, null, 'web has not reported, so the boot is still waiting');

    fs.appendFileSync(logPath, `${readyLine('web')}\n`);
    await ready;
    assert.strictEqual(outcome, 'ready');
  });

  test('a propagation pass holds the gate even on a fully-reported log', async () => {
    const root = stageWatchRoot(watchLog({ pid: process.pid, packages: ['backend', 'web'], reported: ['backend', 'web'] }));
    const markerPath = path.join(root, ...local.VENDOR_PROPAGATION_LOCK.split(path.sep));
    jetpack.write(markerPath, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));

    let outcome = null;
    const ready = local.awaitRunningWatchReady({ monorepoRoot: root, pid: process.pid }).then((result) => { outcome = result; });

    await delay(300);
    assert.strictEqual(outcome, null, 'the watch is idle but a pass is purging framework dists: a leg booting now requires half of one');

    fs.rmSync(markerPath, { force: true });
    await ready;
    assert.strictEqual(outcome, 'ready');
  });

  test('a marker whose owner is gone gates nothing, and is swept', () => {
    const root = stageWatchRoot();
    const markerPath = path.join(root, ...local.VENDOR_PROPAGATION_LOCK.split(path.sep));
    jetpack.write(markerPath, JSON.stringify({ pid: deadPid(), startedAt: new Date().toISOString() }));

    assert.strictEqual(local.vendorPropagationActive(root), false, 'a watch killed mid-pass must not park every later boot');
    assert.strictEqual(fs.existsSync(markerPath), false, 'the stale marker is cleared, not left behind');
  });

  test('a running propagation pass holds its marker for the pass\'s whole life', async (t) => {
    const root = stageWatchRoot();
    const packagesDir = path.join(root, 'packages');
    fs.mkdirSync(path.join(packagesDir, 'web'), { recursive: true });
    let heldDuringPrepare = null;

    const propagation = local.startVendorPropagation({
      packagesDir,
      packages: [], // no fs watchers — poke() is the seam the real ones call
      dependents: [{ name: 'web', dir: path.join(packagesDir, 'web') }],
      quietMs: 10,
      runPrepare: async () => { heldDuringPrepare = local.vendorPropagationActive(root); },
    });

    try {
      // One timeout for the whole pass: raising the marker and clearing it share it.
      const deadline = Date.now() + PASS_TIMEOUT;
      propagation.poke('devkit');
      await t.waitFor(() => assert.strictEqual(heldDuringPrepare, true, 'the marker is up before the first dist is touched'), { timeout: PASS_TIMEOUT });
      await t.waitFor(() => assert.strictEqual(local.vendorPropagationActive(root), false, 'the pass clears its own marker when it lands'), { timeout: Math.max(deadline - Date.now(), 0) });
    } finally {
      propagation.close();
    }
  });

  test('a log this watch never wrote is not read — a foreign pid header gates nothing', async () => {
    // watch-all truncates its log at launch, so a header naming anyone else is a
    // previous run's file: unreadable state, and never a reason to wait 120s.
    const root = stageWatchRoot(watchLog({ pid: deadPid(), packages: ['backend', 'web'], reported: [] }));

    assert.strictEqual(await answeredAtOnce(root), 'ready');
  });

  test('no log at all — the boot goes straight through instead of waiting on a missing file', async () => {
    const root = stageWatchRoot();

    assert.strictEqual(await local.awaitRunningWatchReady({ monorepoRoot: root, pid: process.pid }), 'ready');
  });

  test('a watch that dies mid-wait settles the gate at once — nothing is coming', async () => {
    const gone = deadPid();
    const root = stageWatchRoot(watchLog({ pid: gone, packages: ['backend', 'web'], reported: ['backend'] }));

    assert.strictEqual(await local.awaitRunningWatchReady({ monorepoRoot: root, pid: gone }), 'exit');
  });

  test('a relaunched log whose header names another pid settles the gate — its ready lines are not this watch\'s', async () => {
    // watch-all truncates its log per launch, so a mid-wait SHRINK is a relaunch.
    // Whoever wrote the new file, the pid this boot waits on does not own the
    // log: those ready lines belong to a different watch and must not be
    // conflated with the pass this gate is holding for.
    const chatter = `${Array.from({ length: 40 }, () => "[backend  ] [17:47:26] 'prepare-package': Starting (copy mode)...").join('\n')}\n`;
    const root = stageWatchRoot(watchLog({ pid: process.pid, packages: ['backend', 'web'], reported: ['backend'] }) + chatter);
    const logPath = path.join(root, ...local.WATCH_LOG.split(path.sep));

    let outcome = null;
    const ready = local.awaitRunningWatchReady({ monorepoRoot: root, pid: process.pid }).then((result) => { outcome = result; });

    await delay(300);
    assert.strictEqual(outcome, null, 'web has not reported, so the boot is still waiting');

    // Shorter than what was read (the shrink IS the relaunch signal), a foreign
    // pid header, and every package reporting ready.
    fs.writeFileSync(logPath, watchLog({ pid: deadPid(), packages: ['backend', 'web'], reported: ['backend', 'web'] }));
    await ready;

    assert.strictEqual(outcome, 'exit', 'a log this watch no longer owns is unreadable state, never a ready verdict');
  });

  test('a watch child that exits before reporting settles the wait at once', async () => {
    // Not one ready line printed: a watch that loses the lock race says so and
    // exits 0. The boot must not park on the 120s timeout.
    const watch = local.startMonorepoWatch({ monorepoRoot: rootWithWatch(), env: ownEnv() });

    assert.strictEqual(watch.alreadyRunning, false, 'the watch was started');
    assert.strictEqual(await watch.ready, 'exit');
  });

  test('OMEGA_SKIP_WATCH=1 starts no watch, and nothing is waited for', async () => {
    const watch = local.startMonorepoWatch({ monorepoRoot: rootWithWatch(), env: ownEnv({ OMEGA_SKIP_WATCH: '1' }) });

    assert.strictEqual(await watch.ready, 'skipped');
    assert.deepStrictEqual([watch.alreadyRunning, watch.pid, watch.child], [false, null, null]);
  });
});
