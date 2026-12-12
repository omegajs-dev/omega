/**
 * Test: the stack `omega test` starts for itself goes down on EVERY stop signal,
 * and the kit runner it started goes with it. A run stopped by a supervisor's
 * SIGTERM or a closed terminal's SIGHUP must not die where it stands and leave
 * the firebase tree it spawned on PID 1.
 *
 * The run under test is a REAL child process, detached into its own process
 * group: a signal is only a signal when it arrives at a process. No emulator
 * is booted: startEmulators is the one seam replaced, since what the signal
 * path owes is decided by what it does with the HANDLE. The suites it runs are
 * the real kit runner over one suite that holds, as a real run idles.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, alive, pidIn, mkTmp, SPAWN_DEADLINE } = require('@omega.js/backend/test');

// The run, in its own process. startEmulators hands back what a real boot does:
// a shutdown, a promise that never settles on its own, and a resolved port map.
// The state file counts each time the teardown was ENTERED ('teardown', the
// handler's first line) and each time it finished ('shutdown').
const SIGNAL_DRIVER = `
const fs = require('fs');
const [, , commandPath, emulatorPath, runKitPath, projectDir, statePath, holdRoot] = process.argv;

const TestCommand = require(commandPath);
const EmulatorCommand = require(emulatorPath);
const { runScopes } = require(runKitPath);

EmulatorCommand.prototype.startEmulators = async () => ({
  // Slow on purpose: a real teardown signals a tree and waits on ports, and a
  // second stop signal arriving DURING it is the case the handler must survive.
  shutdown: async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    fs.appendFileSync(statePath, 'shutdown\\n');
  },
  exitPromise: new Promise(() => {}),
  emulatorPorts: { hosting: 15002, firestore: 18080, auth: 19099, ui: 14000 },
});

const command = new TestCommand({ firebaseProjectPath: projectDir, argv: {}, options: {} });
command.log = (message) => {
  if (/Shutting down emulator/.test(String(message))) fs.appendFileSync(statePath, 'teardown\\n');
};
command.logError = () => {};
command.logWarning = () => {};

(async () => {
  const stack = await command.bootEmulator({});
  await runScopes({ scope: 'brand', targetRoot: holdRoot, frameworkRoot: holdRoot, paths: ['hold.test.js'], log: () => {} });
  await stack.done();
})().catch(() => {});
`;

// The one suite the run's kit runner holds on: it names that runner (its
// worker's parent) beside it, then waits to be ended.
const HOLD_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test, parentPid } = require(${JSON.stringify(require.resolve('@omega.js/backend/test'))});

test('hold', async () => {
  fs.writeFileSync(path.join(__dirname, 'runner.pid'), String(parentPid(process.ppid)));
  await new Promise((resolve) => setTimeout(resolve, 100000));
});
`;

/**
 * Start the driver, and wait until the run's kit runner holds on its suite:
 * stop handlers registered, stack "up", suites running.
 * @param {object} t - The case's context.
 * @returns {Promise<object>} The started run, its runner's pid and its state file's reader.
 */
async function bootedRun(t) {
  const dir = mkTmp('omega-test-signal-');
  const holdRoot = mkTmp('omega-test-signal-hold-');
  const statePath = path.join(dir, 'state.txt');
  const runnerFile = path.join(holdRoot, 'test', 'runner.pid');

  // getLogsPath() writes test.log into dist/: the one real folder the run touches.
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'driver.js'), SIGNAL_DRIVER);
  fs.mkdirSync(path.join(holdRoot, 'test'));
  fs.writeFileSync(path.join(holdRoot, 'test', 'hold.test.js'), HOLD_SUITE);

  // Detached: the run leads its OWN process group, so the signal lands on that
  // ONE process, as a supervisor's stop and a closed terminal both deliver it.
  const run = start(process.execPath, [
    path.join(dir, 'driver.js'),
    require.resolve('../../dist/cli/commands/test.js'),
    require.resolve('../../dist/cli/commands/emulator.js'),
    require.resolve('../../dist/vendor/devkit/test/run-kit.js'),
    dir,
    statePath,
    holdRoot,
  ], { detached: true, deadline: SPAWN_DEADLINE * 2 });
  t.after(async () => {
    const runner = pidIn(runnerFile);
    if (runner > 0 && alive(runner)) process.kill(runner, 'SIGKILL');
    await run.end('SIGKILL');
  });

  await t.waitFor(() => assert.ok(pidIn(runnerFile) > 0, `the run reached its suites\n${run.output()}`), { timeout: SPAWN_DEADLINE });

  return {
    run,
    runner: pidIn(runnerFile),
    state: () => (fs.existsSync(statePath) ? fs.readFileSync(statePath, 'utf8') : ''),
  };
}

/**
 * Boot the run, signal it, and prove it took its teardown instead of dying.
 * The only process signalled is the one this case started.
 * @param {object} t - The case's context.
 * @param {string} signal - The stop signal under test.
 */
async function tearsDownOn(t, signal) {
  const { run, runner, state } = await bootedRun(t);

  process.kill(run.pid, signal);
  const exit = await run.done;

  assert.strictEqual(state().includes('shutdown'), true, `${signal} must run the emulator teardown, not Node's default action\n${run.output()}`);
  assert.strictEqual(exit.status, 130, `a signalled run exits 130 on ${signal}, got ${JSON.stringify(exit)}`);

  // The signal is DIRECTED at the verb's pid, never its runner: unless the
  // run takes the runner down itself, the suites keep running on PID 1.
  await t.waitFor(() => assert.strictEqual(alive(runner), false, `${signal} must take the kit runner down too, pid ${runner}`), { timeout: SPAWN_DEADLINE });
}

describe('omega test: the auto-started emulator stack goes down on every stop signal', { skip: process.platform === 'win32' && 'no process groups on Windows' }, () => {
  test('ctrl-c-tears-the-auto-started-stack-down', { timeout: SPAWN_DEADLINE * 4 }, async (t) => {
    await tearsDownOn(t, 'SIGINT');
  });

  test('a-programmatic-stop-tears-the-auto-started-stack-down', { timeout: SPAWN_DEADLINE * 4 }, async (t) => {
    // SIGTERM is how anything but a terminal stops a run: a supervisor, a harness, `kill` with no flag.
    await tearsDownOn(t, 'SIGTERM');
  });

  test('a-closed-terminal-tears-the-auto-started-stack-down', { timeout: SPAWN_DEADLINE * 4 }, async (t) => {
    // Closing the window on a running `omega test` sends SIGHUP.
    await tearsDownOn(t, 'SIGHUP');
  });

  test('a-second-stop-signal-does-not-start-a-second-teardown', { timeout: SPAWN_DEADLINE * 4 }, async (t) => {
    // An impatient Ctrl+C, and a supervisor's escalation, send a second signal
    // while the first teardown still runs; it must not tear the stack down twice.
    const { run, state } = await bootedRun(t);

    process.kill(run.pid, 'SIGINT');
    await t.waitFor(() => assert.ok(state().includes('teardown'), 'the first teardown started'), { timeout: SPAWN_DEADLINE, interval: 1 });

    assert.strictEqual(run.child.exitCode, null, 'the second signal must land while the first teardown is still running');
    process.kill(run.pid, 'SIGINT');
    await run.done;

    assert.strictEqual(state().split('teardown').length - 1, 1, `the teardown is ENTERED once, got ${JSON.stringify(state())}`);
    assert.strictEqual(state().includes('shutdown'), true, `the one teardown still runs to completion, got ${JSON.stringify(state())}`);
  });
});
