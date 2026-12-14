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
const { describe, test, start, alive, pidIn, mkTmp, askUntilEnded, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

// What stands in for the emulator's own tree: a shell and the program it started, each naming its pid in the folder.
const EMULATOR_TREE = 'echo $$ > emulator.pid; sleep 600 & echo $! > java.pid; wait';

// The run, in its own process. startEmulators hands back what a real boot does:
// its child, a shutdown that ends the tree, a promise that settles once the child is
// gone, and a resolved port map. The state file counts each time the teardown was ENTERED
// ('teardown', its first line) and each time it finished ('shutdown').
const SIGNAL_DRIVER = `
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const [, , commandPath, emulatorPath, runKitPath, projectDir, statePath, holdRoot, shutdownMs] = process.argv;
const child = spawn('sh', ['-c', ${JSON.stringify(EMULATOR_TREE)}], { cwd: projectDir, stdio: 'ignore' });

const TestCommand = require(commandPath);
const EmulatorCommand = require(emulatorPath);
const { runScopes } = require(runKitPath);

// One teardown per stack, as a real one has. Slow on purpose: a real one signals a tree and
// waits on ports, and a second stop signal arriving DURING it is the case the run must survive.
let teardown = null;
const shutdown = () => (teardown ??= (async () => {
  await new Promise((resolve) => setTimeout(resolve, Number(shutdownMs)));
  for (const name of ['java.pid', 'emulator.pid']) process.kill(Number(fs.readFileSync(path.join(projectDir, name), 'utf8')));
  fs.appendFileSync(statePath, 'shutdown\\n');
})());

EmulatorCommand.prototype.startEmulators = async function () {
  this.spawned = { shutdown, exitPromise: new Promise((resolve) => child.once('close', resolve)) };
  return { ...this.spawned, child, emulatorPorts: { hosting: 15002, firestore: 18080, auth: 19099, ui: 14000 } };
};

const command = new TestCommand({ firebaseProjectPath: projectDir, argv: {}, options: {} });
command.log = (message) => {
  if (/Shutting down emulator/.test(String(message))) fs.appendFileSync(statePath, 'teardown\\n');
};
command.logError = () => {};
command.logWarning = () => {};

runScopes({
  scope: 'brand', targetRoot: holdRoot, frameworkRoot: holdRoot, log: () => {}, error: () => {},
  prepare: async (runs, run) => ({ done: (await command.bootEmulator({}, run)).done }),
}).then((code) => process.exit(code), () => process.exit(1));
`;

// The one suite the run's kit runner holds on: it names that runner (its worker's
// parent) and two children it starts outside its process group, one shrugging off
// SIGTERM, then waits to be ended, or for a file beside it named `finish`.
const HOLD_SUITE = `const path = require('node:path');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { test, parentPid } = require(${JSON.stringify(require.resolve('@omega.js/backend/test'))});

test('hold', async () => {
  for (const [name, first] of [['deaf', "process.on('SIGTERM', () => {});"], ['polite', '']]) {
    const source = first + "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);";
    spawn(process.execPath, ['-e', source, path.join(__dirname, name + '.pid')], { detached: true, stdio: 'ignore' }).unref();
  }
  fs.writeFileSync(path.join(__dirname, 'runner.pid'), String(parentPid(process.ppid)));
  while (!fs.existsSync(path.join(__dirname, 'finish'))) await new Promise((resolve) => setTimeout(resolve, 50));
});
`;

/**
 * Start the driver, and wait until the run's kit runner holds on its suite:
 * stop handlers registered, stack "up", suites running.
 * @param {object} t - The case's context.
 * @param {number} [shutdownMs] - How long the stand-in emulator's shutdown takes.
 * @returns {Promise<object>} The started run, its runner's pid with the two children's, the stand-in emulator's pids, its state file's reader, and `finish`, which lets the suite end.
 */
async function bootedRun(t, shutdownMs = 300) {
  const dir = mkTmp('omega-test-signal-');
  const holdRoot = mkTmp('omega-test-signal-hold-');
  const statePath = path.join(dir, 'state.txt');
  const suites = () => ['runner', 'deaf', 'polite'].map((name) => pidIn(path.join(holdRoot, 'test', `${name}.pid`)));

  // getLogsPath() writes test.log into dist/: the one real folder the run touches.
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'driver.js'), SIGNAL_DRIVER);
  fs.mkdirSync(path.join(holdRoot, 'test'));
  fs.writeFileSync(path.join(holdRoot, 'test', 'hold.test.js'), HOLD_SUITE);

  // Detached: the run leads its OWN process group, so the signal lands on that
  // ONE process, as a supervisor's stop and a closed terminal both deliver it.
  const run = start(process.execPath, [
    path.join(dir, 'driver.js'),
    require.resolve('../../../dist/cli/commands/test.js'),
    require.resolve('../../../dist/cli/commands/emulator.js'),
    require.resolve('../../../dist/vendor/devkit/test/run-kit.js'),
    dir,
    statePath,
    holdRoot,
    String(shutdownMs),
  ], { detached: true, timeout: SPAWN_TIMEOUT * 2 });
  const emulator = () => ['emulator.pid', 'java.pid'].map((name) => pidIn(path.join(dir, name)));
  t.after(async () => {
    for (const pid of [...suites(), ...emulator()]) if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL');
    await run.end('SIGKILL');
  });

  await t.waitFor(() => assert.ok([...suites(), ...emulator()].every((pid) => pid > 0), `the run reached its suites\n${run.output()}`), { timeout: SPAWN_TIMEOUT });

  return {
    run,
    suites: suites(),
    emulator: emulator(),
    state: () => (fs.existsSync(statePath) ? fs.readFileSync(statePath, 'utf8') : ''),
    finish: () => fs.writeFileSync(path.join(holdRoot, 'test', 'finish'), ''),
  };
}

/**
 * Boot the run, signal it, and prove it took its teardown instead of dying.
 * The only process signalled is the one this case started.
 * @param {object} t - The case's context.
 * @param {string} signal - The stop signal under test.
 * @param {number} code - The exit code it answers with: 128 plus its number.
 * @param {number} [shutdownMs] - How long the stand-in emulator's shutdown takes.
 */
async function tearsDownOn(t, signal, code, shutdownMs) {
  const { run, suites, emulator, state } = await bootedRun(t, shutdownMs);

  process.kill(run.pid, signal);
  const exit = await run.done;

  assert.strictEqual(state().includes('shutdown'), true, `${signal} must run the emulator teardown, not Node's default action\n${run.output()}`);
  assert.strictEqual(exit.status, code, `a signalled run exits ${code} on ${signal}, got ${JSON.stringify(exit)}`);

  // The signal is DIRECTED at the verb's pid, never its runner: unless the run takes
  // the runner and what its suite started down itself, they keep running on PID 1.
  await t.waitFor(() => assert.deepStrictEqual([...suites, ...emulator].filter(alive), [], `${signal} must leave nothing of the run`), { timeout: SPAWN_TIMEOUT });
}

describe('omega test: the auto-started emulator stack goes down on every stop signal', { skip: process.platform === 'win32' && 'no process groups on Windows' }, () => {
  test('ctrl-c-tears-the-auto-started-stack-down', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    await tearsDownOn(t, 'SIGINT', 130);
  });

  test('a-programmatic-stop-tears-the-auto-started-stack-down', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    // SIGTERM is how anything but a terminal stops a run: a supervisor, a harness, `kill` with no flag.
    await tearsDownOn(t, 'SIGTERM', 143);
  });

  test('a-closed-terminal-tears-the-auto-started-stack-down', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    // Closing the window on a running `omega test` sends SIGHUP.
    await tearsDownOn(t, 'SIGHUP', 129);
  });

  test('a run no stop ended takes its stack down and says nothing of it', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, state, finish } = await bootedRun(t);

    finish();
    const { status } = await run.done;

    assert.strictEqual(status, 0, run.output());
    assert.strictEqual(state(), 'shutdown\n', 'the stack went down, with no shutting-down line');
  });

  test('a teardown quicker than the suite\'s end never ends the run ahead of what the suite started', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    await tearsDownOn(t, 'SIGTERM', 143, 10);
  });

  test('a second stop signal cuts the teardown short: the run ends at once, the emulator\'s tree and the kit runner with it', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    // A teardown longer than the case's own timeout, so only the second signal can end the run.
    const { run, suites, emulator, state } = await bootedRun(t, SPAWN_TIMEOUT * 8);

    process.kill(run.pid, 'SIGINT');
    const exit = await askUntilEnded(t, run, () => assert.ok(state().includes('teardown'), 'the first teardown started'));

    assert.strictEqual(exit.timedOut, false, run.output());
    assert.strictEqual(exit.status, 130, JSON.stringify(exit));
    assert.strictEqual(state(), 'teardown\n', 'the teardown was entered once, and never finished');
    await t.waitFor(() => assert.deepStrictEqual([...suites, ...emulator].filter(alive), [], 'nothing of the run is left running'), { timeout: SPAWN_TIMEOUT });
  });
});
