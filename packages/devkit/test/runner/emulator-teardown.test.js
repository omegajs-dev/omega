/**
 * The emulator teardown contract (src/test/firebase-emulator.js).
 *
 * A lane's emulator is a process TREE: a signal at the leader's pid alone leaves
 * the rest holding the lane's pipes, so the lane goes green and node never exits.
 *
 * The real firebase CLI needs a JVM and half a minute, so a stub wears the SHAPE
 * the teardown must survive: a detached group whose child inherits the pipes and
 * outlives a leader-only signal. The proof is a node process that boots one,
 * tears it down with the helper, and EXITS.
 */
const assert = require('node:assert/strict');
const { describe, test, after, alive, groupLives, endTree, mkTmp, ownEnv, run, start, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { realpathSync, writeFileSync } = require('node:fs');
const { delimiter, join } = require('node:path');
const jetpack = require('fs-jetpack');

const { resolvePorts } = require('@omega.js/config');
const { collectStrayEmulators, stopProcessGroup } = require('@omega.js/devkit/test/firebase-emulator');

const HELPER = require.resolve('@omega.js/devkit/test/firebase-emulator');

// The `firebase emulators:start` stand-in: spawn a child that INHERITS the
// pipes (java), announce ready, then wait to be signalled. `hold-sigterm`
// makes the leader ignore SIGTERM, which is what the SIGKILL backstop is for.
const STUB = `
const { spawn } = require('node:child_process');

if (process.argv[2] === 'hold-sigterm') {
  process.on('SIGTERM', () => {});
}

spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit' });
process.stdout.write('All emulators ready\\n');
setTimeout(() => {}, 60000);
`;

// A lane, in miniature: boot the stub the way startEmulator boots firebase,
// read its pipes the way the ready-watch does, stop it, and let node exit on
// its own. Anything still holding a pipe keeps this process alive forever.
const DRIVER = `
const { spawn } = require('node:child_process');
const { stopProcessGroup } = require(process.argv[2]);

const child = spawn(process.execPath, [process.argv[3]], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });

child.stdout.on('data', () => {});
child.stderr.on('data', () => {});

child.stdout.once('data', async () => {
  process.stderr.write('group ' + child.pid + '\\n');
  await stopProcessGroup(child);
  process.stderr.write('stopped\\n');
});
`;

// The java emulator, in miniature: a process that outlives everyone and wears
// the command line the collection pass has to recognise: `--project_id <id>`
// and the `--rules` path inside the lane's own temp dir.
const SLEEPER = `
setTimeout(() => {}, 60000);
`;

// The CLI that LEAKS: firebase-tools spawns the java emulator DETACHED,
// in its own process group, so a signal aimed at this stub's group can never
// reach it, and this stub dies before its graceful shutdown ever runs.
const STRAY_STUB = `
const { spawn } = require('node:child_process');

const [sleeper, projectId, rules] = process.argv.slice(2);
const stray = spawn(
  process.execPath,
  [sleeper, '--project_id', projectId, '--rules', rules],
  { stdio: 'ignore', detached: true },
);
stray.unref();

process.stdout.write('stray ' + stray.pid + '\\n');
`;

// The `firebase` that never reports ready: it starts its emulator detached, as
// the real one does, names both pids, then waits past the limit of the run that boots it.
const NEVER_READY = `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const { join } = require('node:path');

const projectId = process.argv[process.argv.indexOf('--project') + 1];
const stray = spawn(
  process.execPath,
  [process.env.OMEGA_TEST_SLEEPER, '--project_id', projectId, '--rules', join(process.cwd(), 'firestore.rules')],
  { stdio: 'ignore', detached: true },
);
process.stdout.write('group ' + process.pid + ' stray ' + stray.pid + '\\n');
setTimeout(() => {}, 120000);
`;

// The `firebase` that loses a port on each of its first OMEGA_TEST_LOSSES boots, as the real one words it:
// every boot notes the port it was handed, and only one past those reports ready.
const LOSES_A_PORT = `#!/usr/bin/env node
const fs = require('node:fs');
const { emulators } = JSON.parse(fs.readFileSync('firebase.json', 'utf8'));
fs.appendFileSync(process.env.OMEGA_TEST_BOOTS, emulators.firestore.port + '\\n');
if (fs.readFileSync(process.env.OMEGA_TEST_BOOTS, 'utf8').trim().split('\\n').length <= Number(process.env.OMEGA_TEST_LOSSES)) {
  console.log('Error: Could not start Firestore Emulator, port taken. Port ' + emulators.firestore.port + ' is not open on 127.0.0.1');
  process.exit(1);
}
console.log('All emulators ready');
setTimeout(() => {}, 120000);
`;

// The `firebase` whose first boot says ready on a port another program took, then dies of it, as the real one does:
// of a failed bind of its own (`auth`), printed ahead of the ready line, or of its java emulator's (`firestore`), later.
const READY_ON_A_LOST_PORT = `#!/usr/bin/env node
const fs = require('node:fs');
const http = require('node:http');
const { emulators } = JSON.parse(fs.readFileSync('firebase.json', 'utf8'));
fs.appendFileSync(process.env.OMEGA_TEST_BOOTS, emulators.firestore.port + '\\n');
const lost = fs.readFileSync(process.env.OMEGA_TEST_BOOTS, 'utf8').trim().split('\\n').length === 1 && process.env.OMEGA_TEST_LOST;
const answer = lost === 'firestore' ? [404, ''] : [200, 'Ok\\n'];
http.createServer((request, response) => response.writeHead(answer[0]).end(answer[1])).listen(emulators.firestore.port, '127.0.0.1', () => {
  if (lost === 'auth') {
    console.log('Error: An unexpected error has occurred.');
    fs.writeFileSync('firebase-debug.log', '[debug] Error: listen EADDRINUSE: address already in use 127.0.0.1:' + emulators.auth.port + '\\n');
    setTimeout(() => process.exit(2), 250);
  }
  if (lost === 'firestore') {
    setTimeout(() => {
      fs.writeFileSync('firestore-debug.log', 'java.net.BindException: Address already in use\\n');
      process.exit(1);
    }, 500);
  }
  console.log('All emulators ready');
});
`;

// The `firebase` that comes up and opens none of its five ports, which it notes.
const NOTES_ITS_PORTS = `#!/usr/bin/env node
const fs = require('node:fs');
const { firestore, auth, hub, logging } = JSON.parse(fs.readFileSync('firebase.json', 'utf8')).emulators;
fs.writeFileSync(process.env.OMEGA_TEST_BOOTS, JSON.stringify([firestore.port, firestore.websocketPort, auth.port, hub.port, logging.port]));
console.log('All emulators ready');
setTimeout(() => {}, 120000);
`;

// A suite that has its emulators up until a line on its stdin.
const SUITE = `
const { startEmulator } = require(process.argv[2]);

startEmulator({ projectId: 'demo-omega-two-suites', prefix: 'omega-two-suites-' }).then(({ stop }) => {
  console.log('booted');
  process.stdin.once('data', async () => {
    await stop();
    process.exit();
  });
});
`;

// A suite's `before`, in miniature: it has no emulator to stop once the boot
// rejects, and node still has to exit. The error carries what `firebase` printed.
const BOOT_DRIVER = `
const { startEmulator } = require(process.argv[2]);

startEmulator({ projectId: 'demo-omega-failed-boot', prefix: 'omega-failed-boot-' })
  .then(async ({ firestorePort, stop }) => { console.error('booted ' + firestorePort); await stop(); }, (error) => console.error(error.message));
`;

const scripts = jetpack.cwd(mkTmp('omega-emulator-teardown'));
scripts.write('stub.js', STUB);
scripts.write('driver.js', DRIVER);
scripts.write('sleeper.js', SLEEPER);
scripts.write('stray-stub.js', STRAY_STUB);
scripts.write('boot-driver.js', BOOT_DRIVER);
scripts.write('suite.js', SUITE);
writeFileSync(join(scripts.dir('bin').cwd(), 'firebase'), NEVER_READY, { mode: 0o755 });
writeFileSync(join(scripts.dir('bin-lost-port').cwd(), 'firebase'), LOSES_A_PORT, { mode: 0o755 });
writeFileSync(join(scripts.dir('bin-ready-on-a-lost-port').cwd(), 'firebase'), READY_ON_A_LOST_PORT, { mode: 0o755 });
writeFileSync(join(scripts.dir('bin-notes-its-ports').cwd(), 'firebase'), NOTES_ITS_PORTS, { mode: 0o755 });
const STUB_PATH = join(scripts.cwd(), 'stub.js');
const DRIVER_PATH = join(scripts.cwd(), 'driver.js');
const SLEEPER_PATH = join(scripts.cwd(), 'sleeper.js');
const STRAY_STUB_PATH = join(scripts.cwd(), 'stray-stub.js');
const BOOT_DRIVER_PATH = join(scripts.cwd(), 'boot-driver.js');
const SUITE_PATH = join(scripts.cwd(), 'suite.js');

// Gone is the reaper's call, not the teardown's: an init that collects orphans
// on a tick (a cloud container's) takes about two seconds, so the window
// outlasts that and still sits far under the stub's 60-second sleep.
const GROUP_GONE_WINDOW_MS = 5000;

/** Wait until no process in the group <pid> leads answers. */
function groupGone(t, pid, why) {
  return t.waitFor(() => assert.ok(!groupLives(pid), why), { timeout: GROUP_GONE_WINDOW_MS });
}

// ─── The collection pass ──────────────────────────────────────────────

// Every process THIS file spawned, so nothing here can ever outlive the lane,
// and so the cleanup can only ever reach pids of its own making. Real strays on
// this machine (other lanes, the developer's) are never touched by anything below.
const spawned = new Set();
const laneDirs = new Set();

/** Wait until <pid> stops answering. */
function processGone(t, pid, why) {
  return t.waitFor(() => assert.ok(!alive(pid), why), { timeout: 1000 });
}

/**
 * A lane's temp dir, as the emulator's command line will name it: the child
 * gets the path with symlinks resolved (macOS /var → /private/var), while the
 * lane only ever holds the unresolved form.
 */
function laneDir(prefix) {
  const dir = jetpack.tmpDir({ prefix }).cwd();
  laneDirs.add(dir);

  return { dir, rules: join(realpathSync(dir), 'firestore.rules') };
}

/** The java emulator stand-in: detached (its own group), wearing the real argv shape. */
function spawnFakeEmulator({ projectId, rules }) {
  const child = spawn(
    process.execPath,
    [SLEEPER_PATH, '--project_id', projectId, '--rules', rules],
    { stdio: 'ignore', detached: true },
  );
  child.unref();
  spawned.add(child.pid);

  return child.pid;
}

describe('emulator-teardown', () => {
  after(() => {
    for (const pid of spawned) endTree(pid, 'SIGKILL');

    for (const dir of laneDirs) {
      jetpack.remove(dir);
    }
  });

  test('teardown: node exits after a stop, with the pipe-holding grandchild gone', async (t) => {
    const driver = spawn(process.execPath, [DRIVER_PATH, HELPER, STUB_PATH], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });

    let log = '';
    driver.stderr.on('data', (chunk) => { log += String(chunk); });

    const exited = once(driver, 'exit').then(([code]) => code);
    // ref: false, since a won race must not hold THIS process open for the rest of
    // the window either. The live driver keeps the loop alive while it matters.
    const hung = delay(20000, 'HUNG', { ref: false });
    const outcome = await Promise.race([exited, hung]);

    if (outcome === 'HUNG') {
      // Never leave a group behind for the next lane to trip over: the driver's
      // own, and the stub group it left holding the pipes, once the driver named it.
      endTree(driver.pid, 'SIGKILL');
      const stub = log.match(/group (\d+)/);
      if (stub) endTree(Number(stub[1]), 'SIGKILL');
    }

    assert.notStrictEqual(outcome, 'HUNG', `node never exited after the teardown, a pipe is still held:\n${log}`);
    assert.strictEqual(outcome, 0, `the driver died instead of exiting cleanly:\n${log}`);
    assert.match(log, /stopped/, 'the teardown resolved');

    const group = Number(log.match(/group (\d+)/)[1]);
    await groupGone(t, group, 'the child that inherited the pipes was signalled too, not just the leader');
  });

  test('teardown: a group that ignores SIGTERM is SIGKILLed once the backstop window runs out', async (t) => {
    const child = spawn(process.execPath, [STUB_PATH, 'hold-sigterm'], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });

    child.stderr.on('data', () => {});
    await once(child.stdout, 'data');

    const ended = once(child, 'exit');
    let stopped = false;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const stopping = stopProcessGroup(child, { hardKillAfterMs: 300 }).then(() => { stopped = true; });

    t.mock.timers.tick(299);
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(stopped, false, 'the group has its whole window');

    t.mock.timers.tick(1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(stopped, true, 'and no longer');
    await stopping;
    assert.deepStrictEqual(await ended, [null, 'SIGKILL'], 'the backstop ended the leader, not its own 60-second sleep');
    assert.strictEqual(child.stdout.destroyed, true, 'the readable pipe was released');
    assert.strictEqual(child.stderr.destroyed, true, 'the error pipe was released');
    await groupGone(t, child.pid, 'SIGKILL reached the whole group');
  });

  test('boot: one that never reports ready ends its own group and its detached emulator before it rejects', async (t) => {
    const env = ownEnv({
      PATH: [join(scripts.cwd(), 'bin'), process.env.PATH].join(delimiter),
      OMEGA_EMULATOR_READY_TIMEOUT: '3000',
      OMEGA_TEST_SLEEPER: SLEEPER_PATH,
    });
    const { status, stderr } = run(process.execPath, [BOOT_DRIVER_PATH, HELPER], { env });

    const [group, stray] = (stderr.match(/group (\d+) stray (\d+)/) || []).slice(1).map(Number);
    for (const pid of [group, stray].filter(Boolean)) spawned.add(pid);

    assert.match(stderr, /The emulators never reported ready in 3000ms/, 'the boot still fails by its own name');
    assert.strictEqual(status, 0, `node exited by itself once the boot rejected:\n${stderr}`);
    await groupGone(t, group, 'the group of the failed boot is gone');
    await processGone(t, stray, 'and so is the emulator it had started');
  });

  /** Boot a `firebase` that loses a port on its first `losses` boots: the port each boot was handed, and what the boot said. */
  const bootLosing = (losses) => {
    const boots = join(scripts.cwd(), `boots-losing-${losses}.txt`);
    const env = ownEnv({ PATH: [join(scripts.cwd(), 'bin-lost-port'), process.env.PATH].join(delimiter), OMEGA_TEST_BOOTS: boots, OMEGA_TEST_LOSSES: String(losses) });
    const { status, stderr } = run(process.execPath, [BOOT_DRIVER_PATH, HELPER], { env });

    assert.strictEqual(status, 0, stderr);
    return { ports: jetpack.read(boots).trim().split('\n'), stderr };
  };

  for (const [losses, label] of [[1, 'a port'], [2, 'one port, then another,']]) {
    test(`boot: one that loses ${label} to another program is tried again, on other ports`, () => {
      const { ports, stderr } = bootLosing(losses);

      assert.strictEqual(ports.length, losses + 1, `one boot more than it lost:\n${stderr}`);
      assert.strictEqual(new Set(ports).size, ports.length, 'each on a port of its own');
      assert.match(stderr, new RegExp(`booted ${ports.at(-1)}`), 'and the caller gets the last');
    });
  }

  test('boot: one that loses a port three times in a row is given up, naming the last', () => {
    const { ports, stderr } = bootLosing(3);

    assert.strictEqual(ports.length, 3, stderr);
    assert.match(stderr, new RegExp(`Port ${ports[2]} is not open`));
  });

  for (const lost of ['auth', 'firestore']) {
    test(`boot: one that says ready with its ${lost} port held by another program is tried once more, on other ports`, () => {
      const boots = join(scripts.cwd(), `boots-${lost}.txt`);
      const env = ownEnv({ PATH: [join(scripts.cwd(), 'bin-ready-on-a-lost-port'), process.env.PATH].join(delimiter), OMEGA_TEST_BOOTS: boots, OMEGA_TEST_LOST: lost });
      const { status, stderr } = run(process.execPath, [BOOT_DRIVER_PATH, HELPER], { env });

      const ports = jetpack.read(boots).trim().split('\n');
      assert.strictEqual(ports.length, 2, `two boots:\n${stderr}`);
      assert.match(stderr, new RegExp(`booted ${ports[1]}`), 'the caller gets the second');
      assert.strictEqual(status, 0);
    });
  }

  test('boot: two suites at once share no port, and no other run gets one of theirs before it is opened', async (t) => {
    const suites = ['first', 'second'].map((name) => {
      const noted = join(scripts.cwd(), `ports-${name}.json`);
      const env = ownEnv({ PATH: [join(scripts.cwd(), 'bin-notes-its-ports'), process.env.PATH].join(delimiter), OMEGA_TEST_BOOTS: noted });
      return { noted, suite: start(process.execPath, [SUITE_PATH, HELPER], { env, stdin: 'open' }) };
    });
    t.after(async () => {
      for (const { suite } of suites) suite.child.stdin.write('stop\n');
      await Promise.all(suites.map(({ suite }) => suite.done));
    });
    await t.waitFor(() => suites.forEach(({ suite }) => assert.match(suite.stdout(), /^booted\n/, suite.output())), { timeout: SPAWN_TIMEOUT });

    const theirs = suites.flatMap(({ noted }) => jetpack.read(noted, 'json'));
    assert.strictEqual(new Set(theirs).size, 10, `five each: ${theirs.join(', ')}`);

    // This process is one more run, and it wants the very same ones.
    const { ports } = await resolvePorts({ wanted: Object.fromEntries(theirs.map((port) => [`port${port}`, port])) });
    assert.deepStrictEqual(Object.values(ports).filter((port) => theirs.includes(port)), []);
  });

  test('collection: the detached emulator a dead CLI left behind is collected', async (t) => {
    const projectId = 'demo-omega-collect-test';
    const { dir, rules } = laneDir('omega-collect-lane');

    // The CLI stub leaks its emulator and exits, exactly as firebase-tools does
    // when it dies before its own graceful shutdown finishes.
    const cli = spawn(
      process.execPath,
      [STRAY_STUB_PATH, SLEEPER_PATH, projectId, rules],
      { stdio: ['ignore', 'pipe', 'pipe'], detached: true },
    );
    spawned.add(cli.pid);

    const [chunk] = await once(cli.stdout, 'data');
    const strayPid = Number(String(chunk).match(/stray (\d+)/)[1]);
    spawned.add(strayPid);

    await once(cli, 'exit');
    assert.strictEqual(alive(strayPid), true, 'the stub leaked its emulator, which is the shape under test');

    const report = await stopProcessGroup(cli, { collect: { projectId, dir } });

    assert.deepStrictEqual(report.collected, [strayPid], 'the stop path reported the stray it collected');
    await processGone(t, strayPid, 'the leaked emulator is dead after the stop path ran');
  });

  test('collection: a process this lane cannot prove is its own is spared, not killed', async (t) => {
    const projectId = 'demo-omega-collect-test';
    const { dir, rules } = laneDir('omega-collect-lane');

    // Another lane's emulator, in the same temp root: same shape, other project.
    const otherProject = spawnFakeEmulator({ projectId: 'demo-omega-decoy-test', rules });
    // This project's emulator, from some OTHER run: the strays already on this
    // machine wear exactly this shape, and they are not this lane's to kill.
    const otherLane = spawnFakeEmulator({ projectId, rules: laneDir('omega-collect-decoy').rules });
    const mine = spawnFakeEmulator({ projectId, rules });

    const report = await collectStrayEmulators({ projectId, dir });

    assert.deepStrictEqual(report.collected, [mine], 'only the emulator this lane could prove was its own was collected');
    assert.deepStrictEqual(report.spared, [otherLane], 'the same project from another run was reported, not killed');
    await processGone(t, mine, 'this lane collected its own');
    assert.strictEqual(alive(otherProject), true, 'a different project id survived the collection pass');
    assert.strictEqual(alive(otherLane), true, 'a different lane dir survived the collection pass');
  });
});
