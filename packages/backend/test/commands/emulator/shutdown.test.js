/**
 * Test: a stack stop takes the whole family with it. firebase-tools starts each
 * java emulator in its OWN process group, so the group signal shutdown() sends
 * misses them; once the parent is SIGKILLed the jars reparent to PID 1 and hold
 * the ports. The pid record written while the tree was attached is the only
 * surviving link, so the stop path signals it BY PID. The processes below are REAL and detached; only their command lines are
 * fixtures, copied from `ps -o command=` against a booted sandbox emulator. The
 * last cases run the COMMAND, against a `firebase` on PATH that decides only
 * whether the ready marker arrives and when the child exits, so the spawn, the
 * process group, the pid record and the ports stay real.
 */
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const jetpack = require('fs-jetpack');

const EmulatorCommand = require('../../../dist/cli/commands/emulator.js');
const emulatorOrphans = require('../../../dist/cli/commands/emulator-orphans.js');
const WatchCommand = require('../../../dist/cli/commands/watch.js');
const assert = require('node:assert/strict');
const { describe, test, start, alive, mkTmp, withEnv, applyEnv, freePort, askUntilEnded, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { replaceEnv } = require('../../../dist/vendor/devkit/test/replace-env.js');
const { STOP_GRACE_MS } = require('../../../dist/vendor/devkit/process-tree.js');

const { isStoppableEmulatorProcess, listListeningPids } = EmulatorCommand;

const OURS = 'demo-sandbox-brand';

// What the recorded pids actually are, from a booted sandbox emulator.
const FIRESTORE_JAR = 'java -jar cloud-firestore-emulator-v1.21.0.jar --host 127.0.0.1 --port 8080 --project_id demo-sandbox-brand';
const PUBSUB_JAR = 'java -jar cloud-pubsub-emulator-0.8.34-all.jar --host=127.0.0.1 --port=8085';
const NEIGHBOUR_JAR = FIRESTORE_JAR.replace(OURS, 'demo-other-brand');
// The reload watcher, from the same ps: a nodemon the CLI process spawns, not
// firebase-tools, so the record's walk down from the emulator child never reaches it.
const NODEMON_WATCHER = 'nodemon --on-change-only --delay 1 --watch /omega/packages/backend/src --ext js,json --exec node-e-writes-.temp/emulator.log.reset';

// Stand-ins for `firebase emulators:start`, on PATH as `firebase`: what the boot
// path owes its caller is decided by whether the ready marker arrives, and when
// the child exits.
const FIREBASE_READY_THEN_EXITS = '#!/bin/sh\necho "All emulators ready!"\nsleep 0.5\n';
// The dying one still answers the tool probe (`firebase --version`): the
// firebase is installed, and the boot is what fails.
const FIREBASE_DIES_BEFORE_READY = '#!/bin/sh\n[ "$1" = "--version" ] && exit 0\necho "Error: could not start emulators" >&2\nexit 1\n';

// How long a reaped or ended child gets to leave the table, and a delay that
// makes a fire-and-forget shutdown visible.
const GONE_WITHIN_MS = 15000;
const LATE_MS = 200;

/**
 * A real, detached, long-lived process whose command line reads like `marker`.
 * Detached is the point: it sits in its own process group, so the group signal
 * the stop path sends its firebase child can never reach it.
 */
function spawnDetached(marker) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', ...marker.split(' ')], {
    detached: true,
    stdio: 'ignore',
  });

  child.unref();

  return child.pid;
}

/** Whether a child this process started has exited: a zombie still answers `kill(pid, 0)`. */
function exited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

function stopAll(pids) {
  for (const pid of pids) {
    try { process.kill(pid, 'SIGKILL'); } catch (e) { /* already gone */ }
  }
}

/** A PATH whose first `ps` fails for this one pid and is the machine's own for every other read. */
function pathWithoutRow(pid) {
  const dir = mkTmp('omega-stand-in-ps-');
  jetpack.file(path.join(dir, 'ps'), {
    content: `#!/bin/sh\ncase " $* " in *" -p ${pid} "*) echo 'ps is out of order' >&2; exit 1;; esac\nPATH="\${PATH#*:}"\nexec ps "$@"\n`,
    mode: '755',
  });

  return `${dir}${path.delimiter}${process.env.PATH}`;
}

/** Kernel-assigned ports for every emulator name: free, so nothing bumps, and nowhere near the classic map. */
async function freeEmulatorPorts() {
  const emulators = {};
  const taken = new Set();
  for (const name of ['auth', 'functions', 'firestore', 'database', 'hosting', 'storage', 'pubsub', 'ui']) {
    let port = await freePort();
    while (taken.has(port)) port = await freePort();
    taken.add(port);
    emulators[name] = { port: port };
  }
  return emulators;
}

/**
 * An emulator command pointed at a throwaway project dir, with a pid record
 * already written: the state a stop path finds after boot recorded the stack.
 */
function commandWithRecord(pids) {
  const projectDir = mkTmp('omega-shutdown-');
  const command = new EmulatorCommand({ firebaseProjectPath: projectDir, argv: {}, options: {} });
  const lines = [];

  command.log = (message) => lines.push(String(message));
  command.logWarning = (message) => lines.push(String(message));

  jetpack.write(command.getTempPath('emulator-pids.json'), {
    pids: pids,
    projectId: OURS,
    rootPid: pids[0],
    startedAt: new Date().toISOString(),
  });

  return { command, lines };
}

/**
 * An emulator command that can actually BOOT: a throwaway project whose
 * firebase.json names ports nothing else uses, and a `firebase` on PATH that
 * behaves like `script` says. attachVerbLog, ensureStaged and startStageWatch
 * reach outside the project, so they stand down. The boot publishes its port
 * map into process.env, so the whole env is put back when the case ends.
 */
async function bootableCommand(t, script) {
  const projectDir = mkTmp('omega-boot-');
  const savedEnv = { ...process.env };
  t.after(() => replaceEnv(savedEnv));

  const emulators = await freeEmulatorPorts();
  jetpack.write(path.join(projectDir, 'firebase.json'), JSON.stringify({ emulators }, null, 2));
  jetpack.dir(path.join(projectDir, 'dist'));
  jetpack.file(path.join(projectDir, 'bin', 'firebase'), { content: script, mode: '755' });
  t.after(applyEnv({ PATH: `${path.join(projectDir, 'bin')}${path.delimiter}${process.env.PATH}` }));

  const command = new EmulatorCommand({
    firebaseProjectPath: projectDir,
    argv: { https: false, seed: false },
    options: {},
  });
  const lines = [];

  command.log = (message) => lines.push(String(message));
  command.logWarning = (message) => lines.push(String(message));
  command.logError = (message) => lines.push(String(message));
  command.attachVerbLog = () => '';
  command.ensureStaged = () => {};
  command.startStageWatch = () => ({ close: () => {} });

  return { command, lines, ports: emulators };
}

/**
 * Run `fn` with an `lsof` on PATH that stalls as on a network mount, then names a pid no
 * process has: a caller that waited for its answer says so. `exec` is the point: the stalled
 * process must BE the one the lookup spawned, so the bound's kill lands on what holds its stdout.
 * @returns {Promise<{value: *, reached: boolean, answered: boolean}>} What `fn` answered, and whether the stand-in started and got to answer.
 */
async function withHungLsof(fn) {
  const binDir = mkTmp('omega-lsof-');
  const mark = (name) => path.join(binDir, name);
  const answer = `setTimeout(() => { require('fs').writeFileSync('${mark('answered')}', ''); console.log(424242); }, ${SPAWN_TIMEOUT})`;
  jetpack.file(mark('lsof'), { content: `#!/bin/sh\n: > '${mark('reached')}'\nexec '${process.execPath}' -e "${answer}"\n`, mode: '755' });

  const value = await withEnv({ PATH: `${binDir}${path.delimiter}${process.env.PATH}` }, fn);

  return { value, reached: jetpack.exists(mark('reached')) === 'file', answered: jetpack.exists(mark('answered')) === 'file' };
}

/**
 * The background watcher, mocked for the case to a REAL detached process: a
 * nodemon over this repo would start a second live reload lane. What the run
 * owes it is a signal, and a real process proves the signal for real.
 * @returns {object[]} The watchers the run started.
 */
function realWatcherStandIn(t) {
  const watchers = [];

  t.mock.method(WatchCommand.prototype, 'startBackground', function () {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    watchers.push(child);

    return { child, closed: new Promise((resolve) => { child.on('close', resolve); }) };
  });
  t.after(() => stopAll(watchers.map((child) => child.pid)));

  return watchers;
}

/**
 * The stub `firebase`, on PATH: a process group shaped like firebase-tools' own
 * (a shell with a child of its own) that reports ready and then idles until
 * something signals it. `$$` is the group leader the run spawned; `$!` is a
 * member only the GROUP signal reaches. Neither ever binds a port.
 * @param {string} groupPath - Where the stub records its two pids.
 * @param {boolean} ready - Whether it reports ready; one that does not is a boot still going.
 * @returns {string} The script body.
 */
function firebaseGroupThenIdles(groupPath, ready) {
  return [
    '#!/bin/sh',
    '[ "$1" = "--version" ] && exit 0',
    "node -e 'setTimeout(() => {}, 30000)' &",
    `printf '%s %s\\n' "$$" "$!" > "${groupPath}"`,
    ready ? 'echo "All emulators ready!"' : 'echo "Starting emulators"',
    'wait',
    '',
  ].join('\n');
}

/**
 * The run under test, as a REAL child process: a signal is only a signal when
 * it arrives at a process. The recorded-pid reap is proven by the cases above,
 * and here would look at ports outside the throwaway project, so it stands down
 * to a step that takes `reapMs` and then adds a mark to the reap file.
 */
const SIGNAL_DRIVER = `
const fs = require('fs');
const { spawn } = require('child_process');
const [, , projectDir, commandPath, watchPath, statePath, reapPath, reapMs, stageMs] = process.argv;

const EmulatorCommand = require(commandPath);
const WatchCommand = require(watchPath);

WatchCommand.prototype.startBackground = function () {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: 'ignore' });
  child.unref();
  fs.writeFileSync(statePath, String(child.pid));

  return { child, closed: new Promise((resolve) => { child.on('close', resolve); }) };
};

const command = new EmulatorCommand({
  firebaseProjectPath: projectDir,
  argv: { https: false, seed: false },
  options: {},
});

command.attachVerbLog = () => '';
command.ensureStaged = async () => {
  console.log('Staging the target');
  await new Promise((resolve) => setTimeout(resolve, Number(stageMs)));
};
command.startStageWatch = () => ({ close: () => {} });
command.terminateRecordedEmulatorProcesses = async () => {
  await new Promise((resolve) => setTimeout(resolve, Number(reapMs)));
  fs.appendFileSync(reapPath, 'reaped ');
  return [];
};

command.execute();
`;

// The line each step of a boot prints once the run is in it.
const STEP_LINE = { staging: /Staging the target/, booting: /Starting emulators/, ready: /Emulator ready/ };

/**
 * Boot the emulator command in its own process group and wait for it to be in
 * `step`. Its firebase reports ready unless the step is `booting`.
 * @param {object} t - The case's context.
 * @param {{step?: 'staging'|'booting'|'ready', reapMs?: number, stageMs?: number}} [options] - The step, and how long the reap and the stage take.
 * @returns {Promise<object>} The run, every pid it is responsible for when read, and how many reaps ran to their end.
 */
async function bootedRun(t, { step = 'ready', reapMs = 0, stageMs = 0 } = {}) {
  const dir = mkTmp('omega-signal-');
  const groupPath = path.join(dir, 'group.txt');
  const statePath = path.join(dir, 'watcher.txt');
  const reapPath = path.join(dir, 'reap.txt');

  jetpack.write(path.join(dir, 'firebase.json'), JSON.stringify({ emulators: await freeEmulatorPorts() }, null, 2));
  jetpack.dir(path.join(dir, 'dist'));
  jetpack.write(path.join(dir, 'driver.js'), SIGNAL_DRIVER);
  jetpack.file(path.join(dir, 'bin', 'firebase'), { content: firebaseGroupThenIdles(groupPath, step !== 'booting'), mode: '755' });

  // Detached: the run leads its OWN process group, so the signal lands on that
  // ONE process, as `omega dev`'s stop and a closed terminal deliver it.
  const run = start(process.execPath, [
    path.join(dir, 'driver.js'),
    dir,
    require.resolve('../../../dist/cli/commands/emulator.js'),
    require.resolve('../../../dist/cli/commands/watch.js'),
    statePath,
    reapPath,
    String(reapMs),
    String(stageMs),
  ], {
    env: { ...process.env, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}` },
    detached: true,
    timeout: SPAWN_TIMEOUT * 2,
  });
  const pids = () => {
    const [leader, member] = String(jetpack.read(groupPath) || '').trim().split(/\s+/).map(Number);
    return { stub: [leader, member].filter((pid) => pid > 0), watcher: Number(jetpack.read(statePath)) };
  };
  t.after(async () => {
    const { stub, watcher } = pids();
    stopAll([...stub, watcher].filter(Number.isInteger));
    await run.end('SIGKILL');
  });

  await t.waitFor(() => {
    assert.ok(STEP_LINE[step].test(run.output()) && pids().watcher > 0, `the run must reach its step before it can be stopped: ${run.output()}`);
    assert.strictEqual(pids().stub.length, step === 'staging' ? 0 : 2, 'the stub emulator reported its group leader and a member');
  }, { timeout: SPAWN_TIMEOUT });

  return { run, pids, reaps: () => String(jetpack.read(reapPath) || '').split(' ').filter(Boolean).length };
}

/**
 * Boot the run, signal it with `signal`, and prove nothing it started is left.
 * Every process signalled here is one this case started.
 * @param {object} t - The case's context.
 * @param {string} signal - The stop signal under test.
 * @param {{step?: string, reapMs?: number, stageMs?: number, copied?: boolean, pressed?: boolean}} [options] - bootedRun's options, whether a copy of the signal follows it, and whether one more ask does once the first is handled.
 * @returns {Promise<{status: number|null, reaps: number, booted: boolean}>} The run's exit code, how many reaps ran to their end, and whether its firebase ever started.
 */
async function stopsEverything(t, signal, { copied = false, pressed = false, ...options } = {}) {
  const { run, pids, reaps } = await bootedRun(t, options);

  process.kill(run.pid, signal);
  if (copied) process.kill(run.pid, signal);
  // The teardown's first work is the group's signal, so a group gone is a first ask handled
  if (pressed) await askUntilEnded(t, run, () => assert.deepStrictEqual(pids().stub.filter(alive), [], run.output()), signal);

  await t.waitFor(() => assert.ok(exited(run.child), `the run must take its stop path on ${signal}: ${run.output()}`), { timeout: SPAWN_TIMEOUT });
  // Read once the run has ended: a stop during the stage may come ahead of the spawn
  const { stub, watcher } = pids();
  await t.waitFor(() => assert.deepStrictEqual(stub.filter((pid) => alive(pid)), [], `the emulator process group must be gone after ${signal}`), { timeout: GONE_WITHIN_MS });
  await t.waitFor(() => assert.strictEqual(alive(watcher), false, `no watcher may outlive the run on ${signal}`), { timeout: GONE_WITHIN_MS });

  return { status: run.child.exitCode, reaps: reaps(), booted: stub.length > 0 };
}

// The stop path also sweeps the ports it was handed, and on a defaults run the
// SHARED hub/storage numbers with them. A unit test's map is synthetic, so the
// shared pair is never this record's business: every direct call below says so.
const NO_SHARED_SWEEP = { sweepShared: false };

describe('emulator stop path: the recorded stack goes down with it', () => {
  test('the-stop-path-terminates-the-jars-the-group-signal-missed', async (t) => {
    const firestore = spawnDetached(FIRESTORE_JAR);
    const pubsub = spawnDetached(PUBSUB_JAR);
    t.after(() => stopAll([firestore, pubsub]));
    const { command } = commandWithRecord([firestore, pubsub]);

    await command.terminateRecordedEmulatorProcesses({ firestore: await freePort() }, NO_SHARED_SWEEP);

    assert.strictEqual(alive(firestore), false, 'the recorded firestore jar should be stopped');
    assert.strictEqual(alive(pubsub), false, 'the recorded pubsub jar should be stopped');
  });

  test('a-recycled-pid-is-never-a-kill-order', async (t) => {
    // The record names pids, and the OS hands those numbers out again. A
    // recorded number now running something that is not emulator machinery
    // is a stranger, and the stop path has no port to narrow by.
    const stranger = spawnDetached('some-other-tool --serve');
    t.after(() => stopAll([stranger]));
    const { command } = commandWithRecord([stranger]);

    await command.terminateRecordedEmulatorProcesses({ firestore: await freePort() }, NO_SHARED_SWEEP);

    assert.strictEqual(alive(stranger), true, 'a recycled pid running something else must be left alone');
  });

  test('a-recycled-pid-running-another-brands-jar-is-left-alone', async (t) => {
    // The number came back as emulator machinery, so "is this a jar" passes;
    // the jar names ITS project on its own command line, and it is not ours.
    const neighbour = spawnDetached(NEIGHBOUR_JAR);
    t.after(() => stopAll([neighbour]));
    const { command } = commandWithRecord([neighbour]);

    await command.terminateRecordedEmulatorProcesses({ firestore: await freePort() }, NO_SHARED_SWEEP);

    assert.strictEqual(alive(neighbour), true, "another brand's live jar must survive our recorded pid");
  });

  test('a-recorded-pid-that-cannot-be-read-is-said-and-never-signalled-and-the-rest-are-stopped', { skip: process.platform === 'win32' && 'no ps on Windows' }, async (t) => {
    const unreadable = spawnDetached(FIRESTORE_JAR);
    const pubsub = spawnDetached(PUBSUB_JAR);
    t.after(() => stopAll([unreadable, pubsub]));
    const { command, lines } = commandWithRecord([unreadable, pubsub]);

    await withEnv({ PATH: pathWithoutRow(unreadable) }, async () => {
      await command.terminateRecordedEmulatorProcesses({ firestore: await freePort() }, NO_SHARED_SWEEP);
      // The port sweep meets the same pid again, recorded as this run's own.
      await command.terminateOrphanedEmulatorProcesses({ firestore: 1 }, { ...NO_SHARED_SWEEP, isFree: async () => false, listPids: () => [unreadable] });
    });

    assert.strictEqual(alive(pubsub), false, 'the readable one is stopped');
    assert.strictEqual(alive(unreadable), true, 'neither path signals a pid it could not read');
    assert.strictEqual(lines.filter((line) => line.includes(`process ${unreadable} could not be read`)).length, 2, `each path says so: ${lines.join(' | ')}`);
  });

  test('a-port-still-held-by-somebody-else-is-reported-not-killed', async (t) => {
    // The port check is evidence for the human, never a kill order: signaling
    // whatever answers on a port takes down another project's live stack.
    const server = net.createServer();
    t.after(() => server.close());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const { command, lines } = commandWithRecord([]);

    await command.terminateRecordedEmulatorProcesses({ hosting: port }, NO_SHARED_SWEEP);

    assert.strictEqual(server.listening, true, 'the foreign listener keeps its port');
    assert.ok(lines.join('\n').includes(`still in use after shutdown: ${port}`), 'the held port is reported');
  });

  test('a-port-lookup-that-hangs-is-bounded-and-names-nobody', async () => {
    // lsof can stall for MINUTES on a network mount, and the call is
    // synchronous, so an unbounded one blocks the event loop: nothing
    // downstream, not even a test's own timeout, could cut it short.
    const port = await freePort();
    const lookup = await withHungLsof(() => listListeningPids(port));

    assert.strictEqual(lookup.reached, true, 'the hung stub really was reached: a missing lsof names nobody too');
    assert.strictEqual(lookup.answered, false, 'the lookup was cut off at its bound, before any answer');
    assert.deepStrictEqual(lookup.value, [], 'a lookup that never answered names nobody: no ownership, so no kill order');
  });

  test('a-stop-path-whose-lookup-hangs-still-finishes-and-kills-nothing', async (t) => {
    // A held port sends the sweep to lsof, and lsof stalls: the stop path must
    // still reach its verdict in bounded time, and a sweep that could not
    // prove ownership takes the branch it already had: report, not kill.
    const server = net.createServer();
    t.after(() => server.close());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const { command, lines } = commandWithRecord([]);

    const lookup = await withHungLsof(() => command.terminateRecordedEmulatorProcesses({ hosting: port }, NO_SHARED_SWEEP));

    assert.strictEqual(server.listening, true, 'a holder the sweep could not identify keeps its port');
    assert.ok(lines.join('\n').includes(`still in use after shutdown: ${port}`), 'the held port is reported');
    assert.deepStrictEqual([lookup.reached, lookup.answered], [true, false], 'the stop path went on without the answer it asked lsof for');
  });

  test('the-orphan-sweep-runs-before-the-port-verdict', async (t) => {
    // A jar the record never named is the SWEEP's case, not the record's.
    // Polling the ports first spent the whole release window waiting on a
    // port the next step was about to free, then called it somebody else's.
    const server = net.createServer();
    t.after(() => server.close());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const { command, lines } = commandWithRecord([]);
    const portWait = t.mock.method(emulatorOrphans, 'waitForPortsReleased');
    let waitsBeforeSweep = null;

    // The sweep's own kill decision is proven elsewhere; what is under test is
    // WHEN it runs, so it stands in as what it would do to a squatter it owns.
    command.terminateOrphanedEmulatorProcesses = () => {
      waitsBeforeSweep = portWait.mock.callCount();
      server.close();
    };

    await command.terminateRecordedEmulatorProcesses({ hosting: port }, NO_SHARED_SWEEP);

    assert.strictEqual(waitsBeforeSweep, 0, 'the stop path runs the owned-orphan sweep itself, with no wait on the ports before it');
    assert.strictEqual(portWait.mock.callCount(), 1, 'and waits on them once, after it');
    assert.strictEqual(lines.join('\n').includes('still in use'), false, `a port the sweep freed is not somebody else's: ${lines.join(' | ')}`);
  });

  test('the-run-that-shut-down-cleanly-reports-nothing', async (t) => {
    // Everything already gone (the group signal did reach them) and every
    // port free: the stop path is silent, no phantom warnings.
    const gone = spawnDetached(FIRESTORE_JAR);
    stopAll([gone]);
    await t.waitFor(() => assert.strictEqual(alive(gone), false, 'the jar is gone'), { timeout: GONE_WITHIN_MS });

    const { command, lines } = commandWithRecord([gone]);
    await command.terminateRecordedEmulatorProcesses({ firestore: await freePort() }, NO_SHARED_SWEEP);

    assert.strictEqual(lines.length, 0, `a clean stop should say nothing, said: ${lines.join(' | ')}`);
  });

  // ─── the ownership bar the stop path clears ───
  test('a-recorded-pid-still-running-emulator-machinery-is-stoppable', async () => {
    assert.strictEqual(isStoppableEmulatorProcess({ pid: 37088, command: FIRESTORE_JAR }, { pids: [37088], projectId: OURS }), true);
    assert.strictEqual(isStoppableEmulatorProcess({ pid: 37088, command: 'node /Users/ian/some-other-tool/server.js' }, { pids: [37088], projectId: OURS }), false);
    assert.strictEqual(isStoppableEmulatorProcess({ pid: 51001, command: NEIGHBOUR_JAR }, { pids: [], projectId: OURS }), false);
  });

  test('a-command-line-that-names-another-project-outranks-the-record', async () => {
    // Pid membership short-circuited the project check, so a recorded
    // number recycled onto the neighbouring brand's jar read as ours.
    assert.strictEqual(isStoppableEmulatorProcess({ pid: 37088, command: NEIGHBOUR_JAR }, { pids: [37088], projectId: OURS }), false);

    // A jar that names NO project (pubsub never does) is still decided by
    // the record: that is the whole reason the record exists.
    assert.strictEqual(isStoppableEmulatorProcess({ pid: 37088, command: PUBSUB_JAR }, { pids: [37088], projectId: OURS }), true);

    // And with no project id of our own there is nothing to disagree with.
    assert.strictEqual(isStoppableEmulatorProcess({ pid: 37088, command: NEIGHBOUR_JAR }, { pids: [37088], projectId: null }), true);
  });

  // ─── the wiring: the run's exit path joins the stop path ───
  test('the-exit-path-joins-the-shutdown-and-its-reaper', async (t) => {
    // The cases above call the reaper directly, so deleting its call from
    // shutdown(), or the exit path's join, left them green. This one boots
    // the real command and watches the RUN carry it.
    const watchers = realWatcherStandIn(t);
    const { command, ports } = await bootableCommand(t, FIREBASE_READY_THEN_EXITS);
    const reaped = [];

    // Resolves a beat late on purpose: a shutdown that fires and forgets
    // returns before this records anything.
    command.terminateRecordedEmulatorProcesses = async (emulatorPorts, options) => {
      await sleep(LATE_MS);
      reaped.push({ emulatorPorts, options });
      return [];
    };

    await command.execute();

    assert.strictEqual(reaped.length, 1, 'the run must join the shutdown it started, reaper included');
    assert.strictEqual(reaped[0].emulatorPorts.hosting, ports.hosting.port, 'the reaper gets this run\'s RESOLVED port map');
    assert.strictEqual(reaped[0].options.sweepShared, true, 'nothing bumped, so the shared hub/storage ports are this run\'s to sweep');
    await t.waitFor(() => assert.ok(exited(watchers[0]), 'the background watcher goes down with the run'), { timeout: GONE_WITHIN_MS });
  });

  test('a-boot-that-never-came-up-still-tears-down-what-it-started', async (t) => {
    // A failed boot must stop the watcher it had just started and whatever
    // the spawn got as far as, not exit straight out.
    const watchers = realWatcherStandIn(t);
    const { command } = await bootableCommand(t, FIREBASE_DIES_BEFORE_READY);
    const reaped = [];
    command.terminateRecordedEmulatorProcesses = async () => { reaped.push(true); return []; };

    // The one stub the framework's rules name outright: a real exit here
    // takes the test runner with it mid-assertion.
    const exit = t.mock.method(process, 'exit', () => {});

    await command.execute();

    assert.deepStrictEqual(exit.mock.calls.map((call) => call.arguments[0]), [1], 'a failed boot still exits non-zero');
    assert.strictEqual(reaped.length, 1, 'a failed boot runs the same stop path a normal one does');
    await t.waitFor(() => assert.ok(exited(watchers[0]), 'the watcher does not outlive the failed boot'), { timeout: GONE_WITHIN_MS });
  });

  // ─── the stop path is reached on EVERY way this run is asked to stop ───
  test('the-record-names-the-background-watcher-the-descent-cannot-reach', async (t) => {
    // The record walks DOWN from the emulator child; the reload watcher hangs
    // off the CLI process instead, so unnamed, a run that dies without
    // teardown leaves a nodemon no later stop path can name.
    const root = spawnDetached(FIRESTORE_JAR);
    const watcher = spawnDetached(NODEMON_WATCHER);
    t.after(() => stopAll([root, watcher]));
    const { command } = commandWithRecord([]);

    command.backgroundWatcherPid = watcher;
    const pids = command.writeEmulatorPidRecord(root, OURS);

    assert.strictEqual(pids.includes(root), true, 'the emulator child is the record\'s root');
    assert.strictEqual(pids.includes(watcher), true, 'the background watcher is recorded with it');
    assert.strictEqual(command.readEmulatorOwnership().pids.includes(watcher), true, 'and it survives the round trip through the file');
    assert.strictEqual(isStoppableEmulatorProcess({ pid: watcher, command: NODEMON_WATCHER }, command.readEmulatorOwnership()), true, 'so the stop path may signal it');
  });

  test('a-programmatic-stop-takes-the-whole-stack-down', async (t) => {
    // `omega dev` stops its backend child with SIGTERM: the default action
    // would kill THIS process and leave the detached group and the watcher.
    await stopsEverything(t, 'SIGTERM');
  });

  test('a-closed-terminal-takes-the-whole-stack-down', async (t) => {
    // A closed terminal sends SIGHUP, and nothing else would end the same tree.
    await stopsEverything(t, 'SIGHUP');
  });

  test('a-copy-of-the-signal-is-the-same-ask-and-the-teardown-reaches-its-reap-once', async (t) => {
    // npm sends each signal on right behind the terminal's own.
    const { status, reaps } = await stopsEverything(t, 'SIGINT', { copied: true, reapMs: LATE_MS });

    assert.deepStrictEqual({ status, reaps }, { status: 130, reaps: 1 });
  });

  test('a-second-ask-ends-everything-at-once-whatever-the-teardown-waits-on', async (t) => {
    const { status, reaps } = await stopsEverything(t, 'SIGINT', { pressed: true, reapMs: SPAWN_TIMEOUT * 4 });

    assert.deepStrictEqual({ status, reaps }, { status: 130, reaps: 0 });
  });

  test('a-stop-while-the-stack-still-boots-waits-its-reap-out-past-the-step-grace', async (t) => {
    const answer = await stopsEverything(t, 'SIGTERM', { step: 'booting', reapMs: STOP_GRACE_MS + 1000 });

    assert.deepStrictEqual(answer, { status: 143, reaps: 1, booted: true });
  });

  test('a-stop-while-the-target-stages-takes-down-the-stack-that-comes-up-after-it', async (t) => {
    const answer = await stopsEverything(t, 'SIGTERM', { step: 'staging', stageMs: STOP_GRACE_MS / 2 });

    assert.deepStrictEqual(answer, { status: 143, reaps: 1, booted: true });
  });

  test('a-stop-over-a-stage-that-never-ends-still-ends-the-run', async (t) => {
    const answer = await stopsEverything(t, 'SIGTERM', { step: 'staging', stageMs: SPAWN_TIMEOUT * 4 });

    assert.deepStrictEqual(answer, { status: 143, reaps: 0, booted: false });
  });
});
