/**
 * Test: a port taken between the allocator's probe and firebase-tools' bind bumps and retries ONCE, on a throwaway
 * project far from the classic ports. A port the failed boot names is proven against the real firebase-tools; a boot
 * that names none needs Firestore to lose its port at one exact moment, so a stand-in `firebase` script dies for it.
 * Node's own EADDRINUSE wording is parse-level only: firebase-tools' pre-bind check always reports first. The last
 * case boots the same project on an env of the command's own, and nothing of it reaches the process's.
 */
const fs = require('fs');
const net = require('net');
const dgram = require('dgram');
const path = require('path');
const { spawn } = require('child_process');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');

const EmulatorCommand = require('../../../dist/cli/commands/emulator.js');
const { addressInUsePort } = require('../../../dist/cli/commands/emulator-lost-port.js');
const { isPortFree, CLASSIC_PORTS } = require('../../../dist/vendor/config/index.js');
const { readProcessRow } = require('../../../dist/vendor/devkit/process-tree.js');
require('../../../dist/vendor/devkit/test/temp-home.js');
const { describe, test, mkTmp, ownEnv, changedEnvNames, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const frameworkPackage = require('../../../package.json');

// The names the allocator moves, then the ones firebase-tools binds on its own. Every one is declared, because
// a name firebase.json leaves out falls back to its CLASSIC port.
const ALLOCATED_NAMES = ['auth', 'functions', 'firestore', 'database', 'hosting', 'storage', 'pubsub', 'ui'];
const DECLARED_NAMES = [...ALLOCATED_NAMES, 'hub', 'logging', 'eventarc', 'tasks'];

// Each project takes the first free 70-port window inside 21100-21449 from a random start, so no case boots
// onto a port the last one used, or one a leftover on this machine still holds. The windows sit below every
// machine's short-lived socket range and clear of the classic ports, so no stray socket lands in one.
const WINDOW_BASE = 21100;
const WINDOW_COUNT = 5;
let nextWindow = Math.floor(Math.random() * WINDOW_COUNT);

const REALLOCATING = 'was taken while the stack came up; reallocating';

// How long a stopped stack's ports get to come back free.
const PORT_RELEASE_MS = 10000;

/** The ports window `slot` (0 to WINDOW_COUNT - 1) declares: every declared name, and the websocket port. */
function windowPorts(slot) {
  const base = WINDOW_BASE + slot * 70;
  const ports = Object.fromEntries(DECLARED_NAMES.map((name, index) => [name, base + index * 5]));
  ports.websocket = base + 60;

  return ports;
}

/** The declared ports of the first window, from the random start, that nothing on this machine holds. */
async function freeWindowPorts() {
  for (let tried = 0; tried < WINDOW_COUNT; tried++) {
    const ports = windowPorts(nextWindow++ % WINDOW_COUNT);

    if ((await heldOf(Object.values(ports))).length === 0) return ports;
  }

  throw new Error(`every 70-port window in ${WINDOW_BASE}-${WINDOW_BASE + WINDOW_COUNT * 70 - 1} has a held port, so no case has a place to boot`);
}

/**
 * A throwaway backend target the real boot can stage and start: its peers declared (so the scaffold installs
 * nothing), its own demo project id, and every port it declares far from the classic map.
 * @param {object} [options]
 * @param {string} [options.databaseRules] - A database rules path for firebase.json to name.
 */
async function makeProject({ databaseRules } = {}) {
  const projectDir = fs.realpathSync(mkTmp('omega-retry-'));
  const projectId = `demo-omega-retry-${path.basename(projectDir).slice(-6).toLowerCase()}`;
  const ports = await freeWindowPorts();
  const emulators = Object.fromEntries(DECLARED_NAMES.map((name) => [name, { port: ports[name] }]));

  emulators.firestore.websocketPort = ports.websocket;
  emulators.ui.enabled = true;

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
    emulators: { ...emulators, singleProjectMode: true },
  });

  return { projectDir, ports };
}

/**
 * The emulator command over a throwaway project, its log captured. The machine-wide orphan reap stays out: it
 * signals every orphaned emulator-family process on this machine, whoever started it.
 * @param {string} projectDir - The throwaway project.
 * @param {object} env - The env it runs on, which the boot publishes its ports into.
 */
function bootCommand(projectDir, env) {
  const command = new EmulatorCommand({ firebaseProjectPath: projectDir, argv: { https: false, seed: false }, options: {}, env });
  const lines = [];

  command.log = (message) => lines.push(String(message));
  command.logWarning = (message) => lines.push(String(message));
  command.reapMachineOrphans = async () => {};

  return { command, lines };
}

/** The map `.temp/ports.json` publishes right now, or null while there is none to read. */
function publishedPorts(projectDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(projectDir, '.temp', 'ports.json'), 'utf8')).ports;
  } catch (error) {
    // Not published yet, retracted between attempts, or caught mid-write: the next poll reads it whole.
    return null;
  }
}

/** A real listener on 127.0.0.1:`port`, the way a foreign stack would hold it. */
function listen(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.destroy());

    server.once('error', reject);
    server.listen({ port, host: '127.0.0.1' }, () => resolve(server));
  });
}

/** A real UDP socket on the IPv4 wildcard at `port`, the way a stray short-lived socket would sit; returns close(). */
function holdUdp(port) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');

    socket.once('error', reject);
    socket.bind({ port }, () => resolve(() => new Promise((done) => socket.close(() => done()))));
  });
}

/** Close the listeners a case opened. */
function release(servers) {
  return Promise.all(servers.map((server) => new Promise((resolve) => server.close(() => resolve()))));
}

/**
 * Take the auth port the moment a boot attempt publishes it, while firebase-tools is still on its way to its own
 * pre-bind check. `every` holds each new map's auth port; otherwise only the first.
 * @param {string} projectDir - The throwaway project.
 * @param {{every: boolean}} options
 */
function holdPublishedAuth(projectDir, { every }) {
  const maps = [];
  const servers = [];
  const state = { error: null };
  let binding = false;

  const timer = setInterval(async () => {
    const ports = publishedPorts(projectDir);

    if (binding || !ports?.auth || maps.some((map) => map.auth === ports.auth) || (!every && maps.length > 0)) {
      return;
    }

    binding = true;
    maps.push(ports);

    try {
      servers.push(await listen(ports.auth));
    } catch (error) {
      state.error = error;
    }

    binding = false;
  }, 10);

  return { maps, state, release: () => { clearInterval(timer); return release(servers); } };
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

/**
 * Boot the real stack with the declared storage port held, so every attempt reads as bumped and its stop path
 * never sweeps the classic hub and storage ports. Storage is not one of the emulators the boot starts.
 * @param {object} project - From makeProject.
 * @param {Function} fn - Runs with `{ command, lines }` while the hold stands.
 * @param {object} [env] - The command's env, one of its own by default.
 */
async function withBumpedBoot(project, fn, env = ownEnv()) {
  const storage = await listen(project.ports.storage);

  try {
    return await fn(bootCommand(project.projectDir, env));
  } finally {
    await release([storage]);
  }
}

// A firebase whose first boot dies as one does when Firestore itself loses its port (exit 1, no port named), once
// `lost` exists beside it; its next boot comes up.
const LOSING_FIREBASE = `#!/bin/sh
here=$(dirname "$0")
if [ -e "$here/booted" ]; then echo 'All emulators ready!'; exec sleep 60; fi
: > "$here/booted"
while [ ! -e "$here/lost" ]; do sleep 0.05; done
echo 'firestore: Fatal error occurred: Firestore Emulator has exited with code: 1, stopping all running emulators'
exit 1
`;

// A firebase that notes how it was run beside itself and comes up at once; a `--version` probe is no run.
const NOTING_FIREBASE = `#!/bin/sh
[ "$1" = "--version" ] && exit 0
echo "$*" >> "$(dirname "$0")/ran"
echo 'All emulators ready!'
exec sleep 60
`;

/**
 * `script` as the `firebase` an env finds first on its PATH.
 * @param {string} script - The stand-in's source.
 * @returns {{bin: string, env: object}} The folder it sits in, and an env of its own that finds it.
 */
function standInFirebase(script) {
  const bin = mkTmp('omega-retry-bin-');
  jetpack.file(path.join(bin, 'firebase'), { content: script, mode: '755' });

  return { bin, env: ownEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}` }) };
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

/** A process that ignores SIGTERM (noting that it got one beside its state file) and holds a port. */
const SURVIVOR_SOURCE = `const fs = require('fs');
const [port, stateFile] = process.argv.slice(4);
process.on('SIGTERM', () => fs.writeFileSync(stateFile + '.sigterm', ''));
require('net').createServer().listen(Number(port), '127.0.0.1', () => fs.writeFileSync(stateFile, String(process.pid)));
`;

// The run that dies: it starts the survivor in its own group and exits, so the survivor orphans to PID 1.
const LAUNCHER_SOURCE = `require('child_process').spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: 'ignore' }).unref();`;

/** A port nothing holds, from the 20 that start 380 above the window base, clear of every window. */
async function freeHighPort() {
  const first = WINDOW_BASE + 380;

  for (let port = first; port < first + 20; port++) {
    if (await isPortFree(port)) return port;
  }

  throw new Error(`every port in ${first}-${first + 19} is held, so the reap case has nowhere to listen`);
}

describe('emulator boot bumps and retries once when a port is taken mid-bind', () => {
  test('a-port-taken-mid-bind-is-bumped-and-the-boot-retried-once', async (t) => {
    const project = await makeProject();
    const auth = holdPublishedAuth(project.projectDir, { every: false });
    t.after(() => auth.release());

    await withBumpedBoot(project, async ({ command, lines }) => {
      let stack = await command.startEmulators({ https: false });

      try {
        const [first] = auth.maps;
        const { auth: _firstAuth, ...firstOthers } = first;
        const { auth: retryAuth, ...retryOthers } = publishedPorts(project.projectDir);

        assert.strictEqual(auth.state.error, null, 'the hold took the published auth port before firebase-tools did');
        assert.strictEqual(lines.filter((line) => line.includes(REALLOCATING)).length, 1, 'one reallocation, then the stack came up');
        assert.notStrictEqual(stack.emulatorPorts.auth, first.auth, 'the stack that came up is off the held port');
        assert.ok(stack.bumped.includes('auth'), 'the moved name is reported as bumped');
        assert.strictEqual(retryAuth, stack.emulatorPorts.auth, 'the ports file siblings read carries the new auth port');
        assert.deepStrictEqual(retryOthers, firstOthers, 'every other name kept its first allocation');

        // The held auth and storage ports are this test's own listeners, not the stack's.
        const { storage: _storage, auth: _auth, ...declared } = project.ports;
        const bound = [...Object.values(stack.emulatorPorts), ...Object.values(declared)];

        await stack.shutdown();
        stack = null;

        assert.deepStrictEqual(await stillHeld(t, bound), [], 'the stop path freed every port the stack bound');
      } finally {
        if (stack) await stack.shutdown();
      }
    });
  });

  test('a-udp-socket-on-a-wanted-port-moves-that-name-before-the-first-attempt', async (t) => {
    // firebase-tools on macOS counts a UDP socket as a taken port, so the allocator moves off it up front and
    // the boot never spends its one retry on it.
    const project = await makeProject();
    const releaseUdp = await holdUdp(project.ports.auth);
    t.after(releaseUdp);

    await withBumpedBoot(project, async ({ command }) => {
      const stack = await command.startEmulators({ https: false });

      try {
        // Storage is the hold withBumpedBoot keeps, so it moves too.
        const kept = ALLOCATED_NAMES.filter((name) => name !== 'auth' && name !== 'storage');
        const keptPorts = (map) => Object.fromEntries(kept.map((name) => [name, map[name]]));

        assert.strictEqual(command.activeAttempt, 1, 'the stack came up on its first attempt');
        assert.notStrictEqual(stack.emulatorPorts.auth, project.ports.auth, 'auth moved off the held UDP port');
        assert.deepStrictEqual(keptPorts(stack.emulatorPorts), keptPorts(project.ports), 'every other name kept its wanted port');
      } finally {
        await stack.shutdown();
      }
    });
  });

  test('a-second-bind-failure-names-the-port-and-its-holder', async (t) => {
    // Twice on the same wall is not a race any more: the report names the port, and the holder lsof finds
    // for it (this test process), and never signals it.
    const project = await makeProject();
    const auth = holdPublishedAuth(project.projectDir, { every: true });
    let failure = null;

    try {
      failure = await withBumpedBoot(project, ({ command }) => bootFailure(command));
    } finally {
      await auth.release();
    }

    const second = auth.maps[1]?.auth;
    const touched = [...Object.values(project.ports), ...auth.maps.flatMap((map) => Object.values(map))];

    assert.match(failure?.message, new RegExp(`port ${second} \\(auth\\)`), 'the report names the port the retry could not bind');
    assert.match(failure.message, new RegExp(`held by pid ${process.pid}\\b`), 'and the process holding it');
    assert.strictEqual(auth.state.error, null, 'the hold took each published auth port before firebase-tools did');
    assert.strictEqual(auth.maps.length, 2, 'ONE retry, never a loop');
    assert.deepStrictEqual(await stillHeld(t, touched), [], 'nothing of the stack is left listening');
  });

  test('a-failure-with-no-port-in-it-is-not-retried', async (t) => {
    // A rules file that does not exist: firebase-tools refuses the database emulator and exits before ready,
    // naming no port. The retry is for the race this run can do something about, so this fails once.
    const project = await makeProject({ databaseRules: 'missing/database.rules.json' });

    await withBumpedBoot(project, async ({ command, lines }) => {
      const failure = await bootFailure(command);

      assert.ok(!lines.some((line) => line.includes(REALLOCATING)), 'one attempt, no reallocation');
      assert.strictEqual(failure?.addressInUsePort, undefined, 'the failure carries no port tag');
      assert.match(failure?.message, /exited before ready/, 'the boot fails the way it always did');
      const { storage: _held, ...declared } = project.ports;

      assert.deepStrictEqual(await stillHeld(t, Object.values(declared)), [], 'nothing of the stack is left listening');
    });
  });

  test('a-boot-that-names-no-port-is-retried-when-a-stranger-holds-one-of-its-ports', async (t) => {
    const project = await makeProject();
    const { bin, env } = standInFirebase(LOSING_FIREBASE);

    await withBumpedBoot(project, async ({ command, lines }) => {
      const boot = command.startEmulators({ https: false });
      boot.catch(() => {});
      await t.waitFor(() => assert.ok(jetpack.exists(path.join(bin, 'booted')), lines.join('\n')), { timeout: SPAWN_TIMEOUT });
      const lost = publishedPorts(project.projectDir).firestore;
      const stranger = await listen(lost);
      t.after(() => release([stranger]));
      jetpack.write(path.join(bin, 'lost'), '');

      const stack = await boot;
      try {
        assert.strictEqual(lines.filter((line) => line.includes(REALLOCATING)).length, 1, 'one reallocation, then the stack came up');
        assert.notStrictEqual(stack.emulatorPorts.firestore, lost, 'the stack that came up is off the lost port');
        assert.strictEqual(stranger.listening, true, 'the stranger was left alone');
      } finally {
        await stack.shutdown();
      }
    }, env);
  });

  test('a-close-from-an-attempt-no-longer-in-charge-leaves-the-published-files-alone', async () => {
    // The real close handler of a real stack, read after a newer attempt took the token: a late close from a
    // dead first attempt must not unpublish the stack that is actually up, nor delete the config it runs on.
    const project = await makeProject();
    const resolvedConfig = path.join(project.projectDir, 'firebase.resolved.json');

    await withBumpedBoot(project, async ({ command }) => {
      const stack = await command.startEmulators({ https: false });

      command.activeAttempt += 1;
      await stack.shutdown();

      assert.strictEqual(publishedPorts(project.projectDir)?.auth, stack.emulatorPorts.auth, "the stale close leaves the newer attempt's ports file");
      assert.ok(jetpack.exists(resolvedConfig), 'and the config it is running on');
    });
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

  test('every-window-port-sits-below-the-short-lived-range-and-off-the-classic-ports', () => {
    // A window inside the range a machine hands out for short-lived sockets meets a stray one by chance.
    const declared = Array.from({ length: WINDOW_COUNT }, (_, slot) => Object.values(windowPorts(slot))).flat();
    const classic = new Set(Object.values(CLASSIC_PORTS));

    assert.deepStrictEqual(declared.filter((port) => port >= 32768), [], 'every window port is below 32768');
    assert.deepStrictEqual(declared.filter((port) => classic.has(port)), [], 'no window port is a classic port');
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

    const port = await freeHighPort();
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

describe('an emulator boot runs on the env its command was built with', () => {
  test('its-ports-are-published-there-and-the-firebase-on-its-path-is-the-one-run', async () => {
    const project = await makeProject();
    const { bin, env } = standInFirebase(NOTING_FIREBASE);
    const before = { ...process.env };

    await withBumpedBoot(project, async ({ command }) => {
      const stack = await command.startEmulators({ https: false });

      try {
        const { auth, hosting } = project.ports;

        assert.match(jetpack.read(path.join(bin, 'ran')) || '', /^emulators:start .*\n$/, 'one boot, by the stand-in');
        assert.deepStrictEqual([env.OMEGA_AUTH_PORT, env.OMEGA_HOSTING_PORT], [String(auth), String(hosting)]);
        assert.deepStrictEqual(changedEnvNames(before), [], 'the process\'s own env is as it was');
      } finally {
        await stack.shutdown();
      }
    }, env);
  });
});
