/**
 * Test: the ports of an emulator boot, on a throwaway project with ports of its own. One taken between the
 * allocator's probe and its own server's bind bumps and retries, three tries in all. A port the failed boot names, and the two
 * firebase-tools loses in silence (hosting, Pub/Sub), are proven against the real firebase-tools; a boot that names
 * none needs Firestore to lose its port at one exact moment, so a stand-in `firebase` script dies for it. Node's own
 * EADDRINUSE wording is parse-level only: firebase-tools' pre-bind check always reports first. The last cases are a
 * boot that loses none: what it names, what it leaves behind, how its functions are read, a test beside it, and the
 * env it runs on.
 */
const fs = require('fs');
const dgram = require('dgram');
const path = require('path');
const { spawn } = require('child_process');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');

const EmulatorCommand = require('../../../dist/cli/commands/emulator.js');
const { addressInUsePort, hostingPortReader } = require('../../../dist/cli/commands/emulator-lost-port.js');
const { isPortFree, isPortQuiet } = require('../../../dist/vendor/config/index.js');
const { commandOnPath } = require('../../../dist/vendor/devkit/command-path.js');
const { readProcessRow } = require('../../../dist/vendor/devkit/process-tree.js');
const { describe, test, suiteTimeout, needs, mkTmp, ownEnv, changedEnvNames, happensWithin, freePorts, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { backendTarget, emulatorsOn, holdPort, runVerb, childEnv, MARK_SUITE } = require('../../lib/_backend-target.js');
const { bootableCommand } = require('../../lib/_bootable-command.js');
const { firebaseScript, standInTools } = require('../../lib/_firebase-stand-in.js');
const frameworkPackage = require('../../../package.json');

// Thirteen cases that boot or start a program at the kit's own limit, five at four spawns each, one at eight and one at
// eleven, so a case ends on its own verdict first
suiteTimeout(3_900_000);

// Where a test looks for each port a stack binds, the last five being firebase-tools' own.
const TEST_STARTS = {
  auth: 29099,
  functions: 25001,
  firestore: 28080,
  database: 29000,
  hosting: 25002,
  storage: 29199,
  pubsub: 28085,
  ui: 24050,
  hub: 24400,
  logging: 24500,
  eventarc: 29299,
  tasks: 29499,
  websocket: 29150,
};

// How far a project's ports are from each other: a server that moves to the next port by itself lands on none of them.
const APART = 5;

const REALLOCATING = 'was taken while the stack came up; reallocating';

// How long a stopped stack's ports get to come back free.
const PORT_RELEASE_MS = 10000;

/** A free port for every one a stack binds. */
function projectPorts() {
  return freePorts(Object.keys(TEST_STARTS), { apart: APART });
}

/** `ports` as a firebase.json's `emulators` declares them, the UI on. */
function declaredOn(ports) {
  const emulators = emulatorsOn(ports);
  emulators.ui.enabled = true;

  return { ...emulators, singleProjectMode: true };
}

/** The `names` with a port that is not where a test looks first, nor just past it: another run of tests may have the first ones. */
function offTestPorts(ports, names = Object.keys(TEST_STARTS)) {
  return names.filter((name) => !(ports[name] >= TEST_STARTS[name] && ports[name] < TEST_STARTS[name] + 50));
}

/**
 * A throwaway backend target the real boot can stage and start: its peers declared (so the scaffold installs
 * nothing), its own demo project id, and a free port of its own for each one it declares.
 * @param {object} [options]
 * @param {string} [options.databaseRules] - A database rules path for firebase.json to name.
 */
async function makeProject({ databaseRules } = {}) {
  const projectDir = fs.realpathSync(mkTmp('omega-retry-'));
  const projectId = `demo-omega-retry-${path.basename(projectDir).slice(-6).toLowerCase()}`;
  const ports = await projectPorts();

  jetpack.write(path.join(projectDir, 'package.json'), { name: 'retry-fixture', version: '0.0.0', dependencies: frameworkPackage.peerDependencies });
  jetpack.write(path.join(projectDir, '.firebaserc'), { projects: { default: projectId } });
  jetpack.write(path.join(projectDir, 'config', 'omega.json5'), {
    brand: { id: 'retry-fixture' },
    cloud: { provider: 'firebase', config: { projectId } },
    targets: { backend: { type: 'backend' } },
  });
  jetpack.write(path.join(projectDir, 'firebase.json'), {
    firestore: { rules: 'dist/firestore.rules' },
    ...(databaseRules ? { database: { rules: databaseRules } } : {}),
    emulators: declaredOn(ports),
  });

  return { projectDir, ports };
}

/**
 * The backend target the runner suites run in, on ports of its own. makeProject's declares no hosting and no
 * functions, so firebase-tools never starts hosting there and never asks Pub/Sub for a scheduled function's topic.
 * @param {object} [files] - More `{ relativePath: content }` files of the target.
 */
async function wholeProject(files) {
  const ports = await projectPorts();
  const projectDir = backendTarget(files);
  const firebaseJson = path.join(projectDir, 'firebase.json');

  jetpack.write(firebaseJson, { ...jetpack.read(firebaseJson, 'json'), emulators: declaredOn(ports) });

  return { projectDir, ports };
}

/**
 * The emulator command over a throwaway project, its log captured. The machine-wide orphan reap stays out: it
 * signals every orphaned emulator-family process on this machine, whoever started it.
 * @param {string} projectDir - The throwaway project.
 * @param {object} [env] - The env it runs on, which the boot publishes its ports into; one of its own by default.
 */
function bootCommand(projectDir, env = ownEnv({ OMEGA_TEST_PORTS: 'true' })) {
  const command = new EmulatorCommand({ firebaseProjectPath: projectDir, argv: { https: false, seed: false }, options: {}, env });
  const lines = [];

  command.log = (message) => lines.push(String(message));
  command.logWarning = (message) => lines.push(String(message));
  command.reapMachineOrphans = async () => {};

  return { command, lines };
}

/** The map a boot on the ports of tests publishes right now, or null while there is none to read. */
function publishedPorts(projectDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(projectDir, '.temp', 'ports-test.json'), 'utf8')).ports;
  } catch (error) {
    // Not published yet, retracted between attempts, or caught mid-write: the next poll reads it whole.
    return null;
  }
}

/** The name of the config a boot on the ports of tests starts firebase on, `hub` being one of them. */
function configName({ hub }) {
  return `firebase.resolved-test-${hub}.json`;
}

/** The text of that config, undefined while there is none. */
function resolvedConfig(projectDir, ports) {
  return jetpack.read(path.join(projectDir, configName(ports)));
}

/** A real UDP socket on the IPv4 wildcard at `port`, the way a stray short-lived socket would sit; returns close(). */
function holdUdp(port) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');

    socket.once('error', reject);
    socket.bind({ port }, () => resolve(() => new Promise((done) => socket.close(() => done()))));
  });
}

/** Whether something is on `port`. isPortFree would bind it, and so take the port of a server still on its way to it. */
async function answers(port) {
  return !(await isPortQuiet(port));
}

/**
 * Take one port of the map each boot attempt publishes, while firebase-tools is still on its way to it.
 * @param {string} projectDir - The throwaway project.
 * @param {...string} names - The emulator whose port is taken, one for each attempt in turn; an attempt past them keeps its ports.
 */
function holdPublished(projectDir, ...names) {
  const maps = [];
  const releases = [];
  const state = { error: null };
  let binding = false;

  const timer = setInterval(async () => {
    const ports = publishedPorts(projectDir);
    const lost = names[maps.length];

    // A map that names a port taken here is still that attempt's
    if (binding || !lost || !ports?.[lost] || maps.some((map, at) => map[names[at]] === ports[names[at]])) {
      return;
    }

    binding = true;

    try {
      maps.push(ports);
      releases.push(await holdPort(ports[lost]));
    } catch (error) {
      state.error = error;
    }

    binding = false;
  }, 10);

  return { maps, state, release: () => { clearInterval(timer); return Promise.all(releases.map((release) => release())); } };
}

/** The subset of `ports` something still listens on. */
async function heldOf(ports) {
  const unique = [...new Set(ports)];
  const free = await Promise.all(unique.map((port) => isPortFree(port)));

  return unique.filter((port, index) => !free[index]);
}

/** The ports in `ports` still held once they have had PORT_RELEASE_MS to come back free. */
async function stillHeld(t, ports) {
  const freed = await happensWithin(t, async () => assert.deepStrictEqual(await heldOf(ports), []), { timeout: PORT_RELEASE_MS, interval: 200 });

  return freed ? [] : heldOf(ports);
}

// A firebase whose first boot dies as one does when Firestore itself loses its port (exit 1, no port named), once
// `lost` exists beside it; its next boot comes up.
const LOSING_FIREBASE = firebaseScript(`here=$(dirname "$0")
if [ -e "$here/booted" ]; then echo 'All emulators ready!'; exec sleep 60; fi
: > "$here/booted"
while [ ! -e "$here/lost" ]; do sleep 0.05; done
echo 'firestore: Fatal error occurred: Firestore Emulator has exited with code: 1, stopping all running emulators'
exit 1
`);

// A firebase that notes how it was run beside itself and comes up at once; a `--version` probe is no run.
const NOTING_FIREBASE = firebaseScript(`echo "$*" >> "$(dirname "$0")/ran"
echo 'All emulators ready!'
exec sleep 60
`);

// A target's entry that notes beside the target how firebase-tools reads its functions, each time it does: it asks the
// program that loads them over a port, or has it write them to a file it names.
const NOTES_ITS_READER = `const fs = require('node:fs');
const path = require('node:path');
if (process.env.FUNCTIONS_CONTROL_API === 'true') {
  fs.appendFileSync(path.join(__dirname, '..', 'reads'), process.env.FUNCTIONS_MANIFEST_OUTPUT_PATH ? 'file\\n' : 'port\\n');
}
const omega = require('@omega.js/backend');
omega.initialize();
module.exports = omega.functions;
`;

// A target's suite that notes beside the target the ports its run has.
const NOTES_ITS_PORTS = `const fs = require('node:fs');
const path = require('node:path');
const { test, emulator } = require('@omega.js/backend/test');

test('the run has ports', async () => {
  const { config } = await emulator();
  fs.writeFileSync(path.join(__dirname, '..', 'run-ports.json'), JSON.stringify(config.emulatorPorts));
});
`;

/**
 * `script` as the `firebase` an env finds first on its PATH.
 * @param {string} script - The stand-in's source.
 * @returns {{bin: string, env: object}} The folder it sits in, and an env of its own that finds it.
 */
function standInFirebase(script) {
  const { bin, PATH } = standInTools(script);

  return { bin, env: ownEnv({ PATH, OMEGA_TEST_PORTS: 'true' }) };
}

/**
 * A `java` an env finds first, by its PATH and by JAVA_HOME: the first emulator it is asked to start waits, with
 * `starting` written, until `go` is there. It is the real java for every other call.
 * @returns {{bin: string, env: object}} The folder it sits in, and an env of childEnv's that finds it.
 */
function waitingJava() {
  const home = mkTmp('omega-retry-java-');
  const bin = path.join(home, 'bin');
  jetpack.file(path.join(bin, 'java'), { content: `#!/bin/sh
here=$(dirname "$0")
case "$*" in *-jar*) : > "$here/starting"; while [ ! -e "$here/go" ]; do sleep 0.05; done;; esac
exec "${commandOnPath('java')}" "$@"
`, mode: '755' });

  return { bin, env: childEnv({ JAVA_HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` }) };
}

/** The boot's rejection, or null when it came up. */
async function bootFailure(command) {
  try {
    const stack = await command.startEmulators({ https: false });
    await stack.shutdown();
  } catch (error) {
    return error;
  }

  return null;
}

/** Hosting's own line as firebase-tools prints it in colour: the label green and bold, the address underlined and bold. */
function hostingLine(site, port) {
  return `\x1b[32m\x1b[1m✔  hosting[${site}]:\x1b[22m\x1b[39m Local server: \x1b[4m\x1b[1mhttp://127.0.0.1:${port}\x1b[22m\x1b[24m\n`;
}

/** What one reader of port 21120 answers to each piece of one start's output, in turn. */
function answersTo(...pieces) {
  const read = hostingPortReader(21120);

  return pieces.map((piece) => read(piece));
}

/** A process that ignores SIGTERM (noting that it got one beside its state file) and holds a port. */
const SURVIVOR_SOURCE = `const fs = require('fs');
const [port, stateFile] = process.argv.slice(4);
process.on('SIGTERM', () => fs.writeFileSync(stateFile + '.sigterm', ''));
require('net').createServer().listen(Number(port), '127.0.0.1', () => fs.writeFileSync(stateFile, String(process.pid)));
`;

// The run that dies: it starts the survivor in its own group and exits, so the survivor orphans to PID 1.
const LAUNCHER_SOURCE = `require('child_process').spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: 'ignore' }).unref();`;

describe('emulator boot bumps and retries when a port is taken mid-bind, three tries in all', () => {
  test('a-port-taken-mid-bind-is-bumped-and-the-boot-retried-once', async (t) => {
    const project = await makeProject();
    const auth = holdPublished(project.projectDir, 'auth');
    t.after(() => auth.release());
    const { command, lines } = bootCommand(project.projectDir);

    const stack = await command.startEmulators({ https: false });
    t.after(() => stack.shutdown());

    const [first] = auth.maps;
    const { auth: _firstAuth, ...firstOthers } = first;
    const { auth: retryAuth, ...retryOthers } = publishedPorts(project.projectDir);

    assert.strictEqual(auth.state.error, null, 'the hold took the published auth port before firebase-tools did');
    assert.strictEqual(lines.filter((line) => line.includes(REALLOCATING)).length, 1, 'one reallocation, then the stack came up');
    assert.notStrictEqual(stack.emulatorPorts.auth, first.auth, 'the stack that came up is off the held port');
    assert.ok(stack.bumped.includes('auth'), 'the moved name is reported as bumped');
    assert.strictEqual(retryAuth, stack.emulatorPorts.auth, 'the ports file siblings read carries the new auth port');
    assert.deepStrictEqual(retryOthers, firstOthers, 'every other name kept its first allocation');

    // The held auth port is this test's own listener, not the stack's.
    const { auth: _auth, ...declared } = project.ports;
    const bound = [...Object.values(stack.emulatorPorts), ...Object.values(declared)];

    await stack.shutdown();

    assert.deepStrictEqual(await stillHeld(t, bound), [], 'the stop path freed every port the stack bound');
  });

  test('a-udp-socket-on-a-wanted-port-moves-that-name-before-the-first-attempt', async (t) => {
    // firebase-tools on macOS counts a UDP socket as a taken port, so the allocator moves off it up front and
    // the boot never spends a retry on it.
    const project = await makeProject();
    const releaseUdp = await holdUdp(project.ports.auth);
    t.after(releaseUdp);
    const { command } = bootCommand(project.projectDir);

    const stack = await command.startEmulators({ https: false });
    t.after(() => stack.shutdown());

    const { auth, ...others } = stack.emulatorPorts;
    const { auth: wanted, ...wantedOthers } = project.ports;

    assert.strictEqual(command.activeAttempt, 1, 'the stack came up on its first attempt');
    assert.notStrictEqual(auth, wanted, 'auth moved off the held UDP port');
    assert.deepStrictEqual(others, wantedOthers, 'every other name kept its wanted port');
  });

  test('a-boot-that-loses-one-port-then-another-comes-up-on-its-third-try-off-both', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const project = await makeProject();
    const lost = holdPublished(project.projectDir, 'auth', 'firestore');
    t.after(() => lost.release());
    const { command, lines } = bootCommand(project.projectDir);

    const stack = await command.startEmulators({ https: false });
    t.after(() => stack.shutdown());

    const [first, second] = lost.maps;
    const { auth, firestore } = stack.emulatorPorts;
    const told = lines.filter((line) => line.includes(REALLOCATING)).map((line) => /Port \d+ \(\w+\)/.exec(line)?.[0]);

    assert.strictEqual(lost.state.error, null, 'the hold took each published port before firebase-tools did');
    assert.deepStrictEqual(told, [`Port ${first.auth} (auth)`, `Port ${second.firestore} (firestore)`], 'one line for each lost port, in turn');
    assert.deepStrictEqual([auth === first.auth, firestore === second.firestore], [false, false], 'the stack that came up is off both');
    assert.strictEqual(command.activeAttempt, 3);
  });

  test('a-third-bind-failure-ends-the-run-naming-every-lost-port-and-the-holder-of-the-last', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    // Three in a row is no race: the report names the holder lsof finds for the last port (this
    // test process), and never signals it. A fourth try would lose none, and come up.
    const project = await makeProject();
    const names = ['auth', 'firestore', 'database'];
    const lost = holdPublished(project.projectDir, ...names);
    let failure = null;

    try {
      failure = await bootFailure(bootCommand(project.projectDir).command);
    } finally {
      await lost.release();
    }

    const touched = [...Object.values(project.ports), ...lost.maps.flatMap((map) => Object.values(map))];
    const ports = names.map((name, at) => lost.maps[at]?.[name]);

    assert.strictEqual(lost.state.error, null, 'the hold took each published port before firebase-tools did');
    for (const [at, name] of names.entries()) assert.match(failure?.message, new RegExp(`port ${ports[at]} \\(${name}\\)`), 'the report names each port a try could not bind');
    assert.match(failure.message, new RegExp(`Port ${ports[2]} is held by pid ${process.pid}\\b`), 'and the process holding the last');
    assert.deepStrictEqual(await stillHeld(t, touched), [], 'nothing of the stack is left listening');
  });

  test('a-failure-with-no-port-in-it-is-not-retried', async (t) => {
    // A rules file that does not exist: firebase-tools refuses the database emulator and exits before ready,
    // naming no port. The retry is for the race this run can do something about, so this fails once.
    const project = await makeProject({ databaseRules: 'missing/database.rules.json' });
    const { command, lines } = bootCommand(project.projectDir);

    const failure = await bootFailure(command);

    assert.ok(!lines.some((line) => line.includes(REALLOCATING)), 'one attempt, no reallocation');
    assert.strictEqual(failure?.addressInUsePort, undefined, 'the failure carries no port tag');
    assert.match(failure?.message, /exited before ready/, 'the boot fails the way it always did');
    assert.deepStrictEqual(await stillHeld(t, Object.values(project.ports)), [], 'nothing of the stack is left listening');
  });

  test('a-hosting-port-pinned-to-the-one-firebase-never-serves-it-on-is-refused-by-that-reason', async () => {
    // Its other ports are its own picks, and the pin is refused unprobed, so the case never touches 5001.
    const { command, lines } = await bootableCommand(NOTING_FIREBASE);
    const projectDir = command.firebaseProjectPath;
    jetpack.write(path.join(projectDir, 'dist', 'config', 'omega.json5'), {
      brand: { id: 'retry-fixture' },
      cloud: { provider: 'firebase', config: { projectId: 'demo-omega-retry-pin' } },
      targets: { backend: { type: 'backend' } },
      ports: { hosting: 5001 },
    });

    const failure = await bootFailure(command);

    assert.strictEqual(failure?.message, 'Port 5001 (pinned via config ports.hosting) is one firebase never serves hosting on: pick another', lines.join('\n'));
    assert.strictEqual(jetpack.exists(path.join(projectDir, 'bin', 'ran')), false, 'no firebase started');
    assert.strictEqual(command.activeAttempt, 1, 'one attempt, no second boot');
  });

  test('a-boot-that-names-no-port-is-retried-when-a-stranger-holds-one-of-its-ports', async (t) => {
    const project = await makeProject();
    const { bin, env } = standInFirebase(LOSING_FIREBASE);
    const { command, lines } = bootCommand(project.projectDir, env);

    const boot = command.startEmulators({ https: false });
    boot.catch(() => {});
    await t.waitFor(() => assert.ok(jetpack.exists(path.join(bin, 'booted')), lines.join('\n')), { timeout: SPAWN_TIMEOUT });
    const lost = publishedPorts(project.projectDir).firestore;
    t.after(await holdPort(lost));
    jetpack.write(path.join(bin, 'lost'), '');

    const stack = await boot;
    t.after(() => stack.shutdown());

    assert.strictEqual(lines.filter((line) => line.includes(REALLOCATING)).length, 1, 'one reallocation, then the stack came up');
    assert.notStrictEqual(stack.emulatorPorts.firestore, lost, 'the stack that came up is off the lost port');
    assert.strictEqual(await answers(lost), true, 'the stranger was left alone');
  });

  // firebase-tools checks every port before it starts one emulator, so a port taken while Firestore, its first, is on
  // its way is one it loses in silence.
  for (const name of ['hosting', 'pubsub']) {
    test(`a-${name}-port-taken-while-firestore-starts-is-named-and-the-boot-retried-once-off-it`, { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
      const project = await wholeProject();
      const { bin, env } = waitingJava();
      const { command, lines } = bootCommand(project.projectDir, env);

      const boot = command.startEmulators({ https: false });
      boot.catch(() => {});
      await t.waitFor(() => assert.ok(jetpack.exists(path.join(bin, 'starting')), lines.join('\n')), { timeout: SPAWN_TIMEOUT });
      const lost = publishedPorts(project.projectDir)[name];
      t.after(await holdPort(lost));
      jetpack.write(path.join(bin, 'go'), '');

      const stack = await boot;
      t.after(() => stack.shutdown());

      const now = stack.emulatorPorts[name];
      const told = lines.filter((line) => line.includes(`Port ${lost} (${name}) was taken while the stack came up`));

      assert.strictEqual(told.length, 1, `one line names the lost port\n${lines.join('\n')}`);
      assert.notStrictEqual(now, lost, 'the stack that came up is off it');
      assert.deepStrictEqual(
        [publishedPorts(project.projectDir)[name], env[`OMEGA_${name.toUpperCase()}_PORT`]],
        [now, String(now)],
        'the ports file and the env carry the port the boot answers',
      );
      assert.strictEqual(await answers(now), true, 'and the stack serves it');
    });
  }

  test('an-https-port-taken-between-the-preflight-and-its-own-server-is-named-and-the-boot-retried-once-off-it', { skip: needs('mkcert') }, async (t) => {
    const project = await makeProject();
    const { bin, env } = standInFirebase(NOTING_FIREBASE);
    const { command, lines } = bootCommand(project.projectDir, env);

    // The real preflight, with a stranger on the public port the moment the first attempt's has passed.
    const { preflightEmulatorPorts } = command;
    let lost = null;
    command.preflightEmulatorPorts = async (projectDir, ports, ...rest) => {
      await preflightEmulatorPorts.call(command, projectDir, ports, ...rest);
      if (lost !== null) return;
      lost = ports.https;
      t.after(await holdPort(lost));
    };

    const stack = await command.startEmulators({ https: true });
    t.after(() => stack.shutdown());

    const { https } = stack.emulatorPorts;
    const told = lines.filter((line) => line.includes(`Port ${lost} (https) was taken while the stack came up`));

    assert.strictEqual(told.length, 1, `one line names the lost port\n${lines.join('\n')}`);
    assert.notStrictEqual(https, lost, 'the stack that came up is off it');
    assert.strictEqual(publishedPorts(project.projectDir).https, https, 'the ports file carries the new one');
    assert.strictEqual(await answers(https), true, 'and the HTTPS server answers there');
    assert.match(jetpack.read(path.join(bin, 'ran')) || '', /^emulators:start .*\n$/, 'no firebase had started when the port was lost');
  });

  test('a-close-from-an-attempt-no-longer-in-charge-leaves-the-published-files-alone', async (t) => {
    // The real close handler of a real stack, read after a newer attempt took the token: a late close from a
    // dead first attempt must not unpublish the stack that is actually up, nor write over the config it runs on.
    const project = await makeProject();
    // A port that moved, so that config is not what firebase.json says
    t.after(await holdPort(project.ports.auth));
    const { command } = bootCommand(project.projectDir);

    const stack = await command.startEmulators({ https: false });
    t.after(() => stack.shutdown());
    const running = resolvedConfig(project.projectDir, stack.emulatorPorts);
    assert.ok(running, 'the boot wrote the config it starts on');
    command.activeAttempt += 1;
    await stack.shutdown();

    assert.strictEqual(publishedPorts(project.projectDir)?.auth, stack.emulatorPorts.auth, "the stale close leaves the newer attempt's ports file");
    assert.strictEqual(resolvedConfig(project.projectDir, stack.emulatorPorts), running, 'and the config it is running on');
  });

  test('a-port-taken-line-in-either-wording-names-only-a-port-this-run-allocated', () => {
    const warning = '⚠  database: Port 9001 is not open on localhost (127.0.0.1,::1), could not start Database Emulator.';
    const output = `${warning}\nError: Could not start Database Emulator, port taken.\n`;
    const nodeWording = '⚠  emulators: Error: listen EADDRINUSE: address already in use 127.0.0.1:9099';

    assert.strictEqual(addressInUsePort(warning, [9099, 9001]), 9001, 'the warning names an allocated port');
    assert.strictEqual(addressInUsePort(output, [9099, 9001]), 9001, 'the whole exit reads as that same port');
    assert.strictEqual(addressInUsePort(output, [9099, 9002]), null, 'a port this run never allocated is no bump');
    assert.strictEqual(addressInUsePort(nodeWording, [9099, 9001]), 9099, "node's own bind failure reads the same");
    assert.strictEqual(addressInUsePort('Error: listen EADDRINUSE: address already in use :::9099', [9099]), 9099, 'in its IPv6 form too');
    assert.strictEqual(addressInUsePort(nodeWording, [9001]), null, 'and names no bump for a port this run never asked for');
  });

  test('the-first-hosting-line-alone-says-whether-hosting-took-the-port-it-was-given', () => {
    const ofAnApp = '\x1b[90m> \x1b[39m Local server: http://127.0.0.1:3000\n';

    assert.deepStrictEqual(answersTo(hostingLine('demo-site', 21120)), [null], 'it took its port');
    assert.deepStrictEqual(answersTo(hostingLine('demo-site', 21121)), [21120], 'it moved, so the given port is the lost one');
    assert.deepStrictEqual(answersTo(hostingLine('demo-site', 21120), hostingLine('demo-second', 21125)), [null, null], 'a second site has a port of its own');
    assert.deepStrictEqual(answersTo(ofAnApp, hostingLine('demo-site', 21121)), [null, 21120], "an app's own line is no hosting line, and uses up none");
  });

  test('a-hosting-line-cut-inside-its-port-is-read-with-the-rest-of-it', () => {
    // The line as two chunks, the first ending on `...:211`
    const cut = (line) => {
      const at = line.indexOf('127.0.0.1:') + '127.0.0.1:211'.length;
      return [line.slice(0, at), line.slice(at)];
    };

    assert.deepStrictEqual(answersTo(...cut(hostingLine('demo-site', 21120))), [null, null], 'half a number is no other port');
    assert.deepStrictEqual(answersTo(...cut(hostingLine('demo-site', 21121))), [null, 21120], 'and the whole one still says it moved');
  });

  test('the-stale-reap-takes-a-sigterm-survivor-down-and-waits-for-its-port', async (t) => {
    // A dead run's survivor: orphaned to PID 1, ignoring SIGTERM, holding a port. The reap proves it is this
    // project's by its live row, escalates, and asks about the port only once the pid is gone.
    const projectDir = fs.realpathSync(mkTmp('omega-retry-reap-'));
    const projectId = 'demo-omega-retry-reap';
    const command = new EmulatorCommand({ firebaseProjectPath: projectDir, argv: {}, options: {} });
    const survivorPath = path.join(projectDir, 'emulator-survivor.js');
    const stateFile = path.join(projectDir, 'survivor.pid');
    const lines = [];

    command.log = (message) => lines.push(String(message));
    command.logWarning = (message) => lines.push(String(message));
    jetpack.write(survivorPath, SURVIVOR_SOURCE);
    // Only ever the survivor this case started, and only while its live row is still that survivor.
    t.after(() => {
      const survivorPid = Number(jetpack.read(stateFile));
      if (survivorPid && readProcessRow(survivorPid)?.command.includes(survivorPath)) process.kill(survivorPid, 'SIGKILL');
    });

    const { firestore: port } = await freePorts(['firestore']);
    const launcher = spawn(process.execPath, ['-e', LAUNCHER_SOURCE, survivorPath, '--project_id', projectId, String(port), stateFile], { stdio: 'ignore' });

    await new Promise((resolve) => launcher.once('exit', resolve));
    await t.waitFor(() => assert.ok(jetpack.exists(stateFile), 'the survivor is listening'), { timeout: SPAWN_TIMEOUT, interval: 20 });
    const pid = Number(jetpack.read(stateFile));

    jetpack.write(command.getTempPath('emulator-pids.json'), {
      pids: [pid],
      projectId,
      rootPid: launcher.pid,
      ports: { firestore: port },
      startedAt: new Date().toISOString(),
    });

    await command.reapStaleRecordedProcesses(command.readEmulatorOwnership());

    assert.ok(jetpack.exists(`${stateFile}.sigterm`), 'the survivor got SIGTERM first, and stayed');
    assert.match(lines.join('\n'), /Reaped 1 recorded process left by a previous run \(1 needed SIGKILL\)/, 'so the reap escalated');
    assert.strictEqual(readProcessRow(pid), null, 'and the pid is gone');
    const portFree = await isPortFree(port);
    assert.ok(portFree, 'its port reads free');
    assert.ok(!lines.join('\n').includes('still closing'), 'and was never reported as held');
  });
});

describe('an emulator boot that loses no port', () => {
  test('it-starts-firebase-on-a-config-that-names-all-five-of-its-own-ports-and-leaves-firebase-json-alone', async (t) => {
    // Its firebase.json names none of the five, as a brand's own does.
    const { command } = await bootableCommand(NOTING_FIREBASE);
    const at = (name) => path.join(command.firebaseProjectPath, name);
    const before = jetpack.read(at('firebase.json'));

    const stack = await command.startEmulators({ https: false });
    t.after(() => stack.shutdown());

    const resolved = resolvedConfig(command.firebaseProjectPath, stack.emulatorPorts);
    assert.ok(resolved, 'the boot wrote the config it starts on');
    const { hub, logging, eventarc, tasks, firestore } = JSON.parse(resolved).emulators;
    const named = { hub: hub?.port, logging: logging?.port, eventarc: eventarc?.port, tasks: tasks?.port, websocket: firestore.websocketPort };

    assert.deepStrictEqual(offTestPorts(named, Object.keys(named)), [], JSON.stringify(named));
    assert.ok(jetpack.read(at('bin/ran')).includes(`--config ${configName(stack.emulatorPorts)}`), 'firebase is started on it');
    assert.strictEqual(jetpack.read(at('firebase.json')), before);
  });

  test('that-config-names-the-port-a-server-moved-to-while-it-is-up', async (t) => {
    const { command, ports } = await bootableCommand(NOTING_FIREBASE);
    t.after(await holdPort(ports.auth));

    const stack = await command.startEmulators({ https: false });
    t.after(() => stack.shutdown());

    const { auth } = JSON.parse(resolvedConfig(command.firebaseProjectPath, stack.emulatorPorts)).emulators;
    assert.notStrictEqual(auth.port, ports.auth, 'auth moved off the held port');
    assert.strictEqual(auth.port, stack.emulatorPorts.auth);
  });

  test('that-config-has-the-text-of-firebase-json-once-it-has-ended', async () => {
    const { command } = await bootableCommand(NOTING_FIREBASE);

    const stack = await command.startEmulators({ https: false });
    await stack.shutdown();

    assert.strictEqual(resolvedConfig(command.firebaseProjectPath, stack.emulatorPorts), jetpack.read(path.join(command.firebaseProjectPath, 'firebase.json')));
  });

  test('a-start-that-lost-its-hub-port-has-that-text-back-in-its-first-config-while-it-runs-on-its-second', async (t) => {
    const project = await makeProject();
    // A port that moved, so the first config is not what firebase.json says
    t.after(await holdPort(project.ports.auth));
    const { bin, env } = standInFirebase(LOSING_FIREBASE);
    const { command, lines } = bootCommand(project.projectDir, env);

    const boot = command.startEmulators({ https: false });
    boot.catch(() => {});
    await t.waitFor(() => assert.ok(jetpack.exists(path.join(bin, 'booted')), lines.join('\n')), { timeout: SPAWN_TIMEOUT });
    const first = publishedPorts(project.projectDir);
    t.after(await holdPort(first.hub));
    jetpack.write(path.join(bin, 'lost'), '');
    const stack = await boot;
    t.after(() => stack.shutdown());

    assert.notStrictEqual(stack.emulatorPorts.hub, first.hub, lines.join('\n'));
    assert.strictEqual(resolvedConfig(project.projectDir, first), jetpack.read(path.join(project.projectDir, 'firebase.json')));
    assert.strictEqual(JSON.parse(resolvedConfig(project.projectDir, stack.emulatorPorts)).emulators.hub.port, stack.emulatorPorts.hub);
  });

  test('the-next-omega-test-of-a-target-leaves-its-folder-as-the-first-left-it', { timeout: SPAWN_TIMEOUT * 11 }, async () => {
    // The real firebase-tools, which makes files of its own where it is started. A stack's config is named for its
    // hub's port, so both runs have the same one, whatever else runs on this computer.
    const dir = backendTarget({ 'test/ran.test.js': MARK_SUITE }, { ports: await freePorts(['hub']) });
    const testRun = async () => {
      const { status, output } = await runVerb(dir, [], { timeout: SPAWN_TIMEOUT * 5 });
      assert.strictEqual(status, 0, output);
    };
    // Moves when anything in the folder is made, renamed or removed
    const changedAt = () => fs.statSync(dir, { bigint: true }).ctimeNs;

    await testRun();
    const before = changedAt();
    await testRun();

    assert.strictEqual(changedAt(), before);
  });

  test('it-comes-up-on-its-first-try-reads-its-functions-through-a-file-and-answers-a-request', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const project = await wholeProject({ 'src/index.js': NOTES_ITS_READER });
    const { command } = bootCommand(project.projectDir, childEnv());

    const stack = await command.startEmulators({ https: false });
    t.after(() => stack.shutdown());

    assert.strictEqual(command.activeAttempt, 1);
    const reads = jetpack.read(path.join(project.projectDir, 'reads')) || '';
    assert.deepStrictEqual([...new Set(reads.split('\n').filter(Boolean))], ['file'], 'no program served the functions on a port of its own');
    const response = await fetch(`http://127.0.0.1:${stack.emulatorPorts.hosting}/omega/health`);
    assert.strictEqual((await response.json()).status, 'healthy');
  });

  test('an-omega-test-of-another-brand-comes-up-beside-it-on-the-ports-of-tests-and-it-still-answers-on-its-own', { timeout: SPAWN_TIMEOUT * 8 }, async (t) => {
    const project = await makeProject();
    const { command } = bootCommand(project.projectDir);
    const stack = await command.startEmulators({ https: false });
    t.after(() => stack.shutdown());
    const answering = async () => {
      const names = Object.keys(project.ports);
      const taken = await Promise.all(names.map((name) => answers(project.ports[name])));
      return names.filter((name, at) => taken[at]);
    };
    const before = await answering();
    assert.ok(before.includes('auth'), `the first run answers on its own ports: ${before.join(', ')}`);

    // Its firebase.json names the usual ports, and the verb alone knows that it is a test.
    const dir = backendTarget({ 'test/ports.test.js': NOTES_ITS_PORTS });
    const { status, output } = await runVerb(dir, [], { env: { OMEGA_TEST_PORTS: undefined }, timeout: SPAWN_TIMEOUT * 5 });

    assert.strictEqual(status, 0, output);
    const ports = jetpack.read(path.join(dir, 'run-ports.json'), 'json');
    assert.deepStrictEqual(offTestPorts(ports), [], JSON.stringify(ports));
    assert.deepStrictEqual(await answering(), before);
  });
});

describe('an emulator boot runs on the env its command was built with', () => {
  test('its-ports-are-published-there-and-the-firebase-on-its-path-is-the-one-run', async (t) => {
    const project = await makeProject();
    const { bin, env } = standInFirebase(NOTING_FIREBASE);
    const before = { ...process.env };
    const { command } = bootCommand(project.projectDir, env);

    const stack = await command.startEmulators({ https: false });
    t.after(() => stack.shutdown());
    const { auth, hosting } = project.ports;

    assert.match(jetpack.read(path.join(bin, 'ran')) || '', /^emulators:start .*\n$/, 'one boot, by the stand-in');
    assert.deepStrictEqual([env.OMEGA_AUTH_PORT, env.OMEGA_HOSTING_PORT], [String(auth), String(hosting)]);
    assert.deepStrictEqual(changedEnvNames(before), [], 'the process\'s own env is as it was');
  });
});
