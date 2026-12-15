/**
 * Test: a stop that lands while the emulator still boots, and an emulator that
 * ends by itself. The real verb in a
 * process of its own, `omega test` or `omega emulator`, over a scratch target
 * whose ports are its own and a stand-in `firebase` on PATH that never reports
 * ready. The spawn, the process groups, the pid record, the sweep and the ports
 * are real. What reaches past the target stands down: the machine-wide orphan
 * reap, the framework watch and the shared ports' half of the sweep.
 */
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, alive, mkTmp, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { backendTarget, freePins, emulatorsOn, childEnv, MARK_SUITE } = require('../../lib/_backend-target.js');
const { isPortFree } = require('../../../dist/vendor/config/index.js');
const { STOP_GRACE_MS } = require('../../../dist/vendor/devkit/process-tree.js');

const cliFile = (name) => JSON.stringify(require.resolve(`../../../dist/cli/${name}`));

// The verb's CLI. It writes `port-wait` once a teardown has only its ports left to wait on, and `swept` once a whole sweep,
// held up for SWEEP_MS first, has ended.
const CLI = `const fs = require('node:fs');
const emulator = require(${cliFile('commands/emulator.js')}).prototype;
require(${cliFile('commands/watch.js')}).prototype.startBackground = () => null;
emulator.reapMachineOrphans = async () => {};
const { terminateRecordedEmulatorProcesses: sweep, terminateOrphanedEmulatorProcesses: orphans } = emulator;
emulator.terminateOrphanedEmulatorProcesses = async function (...args) {
  await orphans.apply(this, args);
  fs.writeFileSync('port-wait', '');
};
emulator.terminateRecordedEmulatorProcesses = async function (ports, options) {
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.SWEEP_MS)));
  const held = await sweep.call(this, ports, { ...options, sweepShared: false });
  fs.writeFileSync('swept', '');
  return held;
};
require(${JSON.stringify(require.resolve('../../../dist/vendor/devkit/omega-bin.js'))}).exitWith(require(${cliFile('run.js')}).run());
`;

// What every stand-in does first: answer nothing to any command but a boot, then name its pid, one line per boot.
const FIREBASE = (body) => `#!/bin/sh
[ "$1" = "emulators:start" ] || exit 0
echo $$ >> boots
${body}
`;

// The jar a boot got as far as: in a process group of its own, named as firebase-tools names one, on the port it was given.
const JAR = `const { ports } = JSON.parse(require('node:fs').readFileSync('.temp/ports.json', 'utf8'));
require('node:fs').appendFileSync('jars', process.pid + '\\n');
require('node:net').createServer().listen(ports.firestore, '127.0.0.1', () => require('node:fs').writeFileSync('jar.pid', String(process.pid)));`;

// A firebase that started its jar, and then does what `next` says once the jar is up.
const withJar = (next) => `exec node -e '
  require("node:child_process").spawn(process.execPath, ["-e", process.env.JAR, "cloud-firestore-emulator"], { detached: true, stdio: "ignore" });
  const up = setInterval(() => {
    if (!require("node:fs").existsSync("jar.pid")) return;
    clearInterval(up);
    console.log("the stand-in is booting");
    ${next}
  }, 20);'`;
const HOLDS_A_JAR = withJar('');

/**
 * Start a verb over a fresh target and wait until its first firebase is booting.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {string[]} argv - The verb and its flags
 * @param {{firebase: string, sweepMs?: number, files?: object}} options - The stand-in's body once it has named its pid, how long each sweep is held up, and more files of the target
 * @returns {Promise<{run: object, wrote: function(string): boolean, boots: function(): number[], jars: function(): number[], at: function(string): string, ports: function(): object}>} The run, its
 *   target's files, each firebase's pid and each jar's in boot order, and the ports the boot took by name, which a boot that has ended retracted
 */
async function bootingVerb(t, argv, { firebase, sweepMs = 0, files = {} }) {
  const ports = await freePins();
  const dir = backendTarget({
    'firebase.json': JSON.stringify({
      firestore: { rules: 'dist/firestore.rules' },
      emulators: emulatorsOn(ports),
    }),
    'test/ran.test.js': MARK_SUITE,
    'cli.js': CLI,
    ...files,
  });
  const bin = mkTmp('omega-boot-stop-bin-');
  fs.writeFileSync(path.join(bin, 'firebase'), FIREBASE(firebase), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'java'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const at = (name) => path.join(dir, name);
  const pidsIn = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8').split('\n').filter(Boolean).map(Number) : []);
  const [boots, jars] = [() => pidsIn('boots'), () => pidsIn('jars')];
  const run = start(process.execPath, ['cli.js', ...argv], {
    cwd: dir,
    env: childEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, SWEEP_MS: String(sweepMs), JAR }),
    detached: true,
    timeout: SPAWN_TIMEOUT * 2,
  });
  t.after(async () => {
    await run.end('SIGKILL');
    for (const pid of [...boots(), ...jars()]) if (alive(pid)) process.kill(pid, 'SIGKILL');
  });

  await t.waitFor(() => assert.match(run.output(), /the stand-in is booting/), { timeout: SPAWN_TIMEOUT, interval: 50 });
  return { run, boots, jars, at, wrote: (name) => fs.existsSync(at(name)), ports: () => JSON.parse(fs.readFileSync(at('.temp/ports.json'), 'utf8')).ports };
}

/** Hold `port` as another stack would, from here to the case's end. */
async function holdPort(t, port) {
  const stranger = net.createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => stranger.once('error', reject).listen(port, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { stranger.close(resolve); }));
}

describe('a stop while the emulator still boots', { skip: process.platform === 'win32' && 'no process groups on Windows' }, () => {
  test('omega test waits its whole sweep out, and every port of the boot is free when it exits', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    // A sweep longer than the two graces a step a stop cut short is given
    const { run, boots, jars, wrote, ports: readPorts } = await bootingVerb(t, ['test'], { sweepMs: STOP_GRACE_MS * 3, firebase: HOLDS_A_JAR });
    const ports = readPorts();

    run.child.kill('SIGTERM');
    const { status } = await run.done;

    assert.strictEqual(wrote('swept'), true, `the sweep ended before the verb did\n${run.output()}`);
    assert.strictEqual(status, 143, run.output());
    assert.deepStrictEqual([...boots(), ...jars()].filter(alive), [], 'nothing of the boot is left running');
    const held = [];
    for (const [name, port] of Object.entries(ports)) if (!await isPortFree(port)) held.push(name);
    assert.deepStrictEqual(held, [], 'every port the boot took is free');
  });

  test('a failed boot that named its lost port is not booted again when the stop comes in its port wait', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, boots, at, wrote, ports } = await bootingVerb(t, ['emulator', '--no-https', '--no-seed'], {
      firebase: `echo 'the stand-in is booting'\nwhile [ ! -s lost ]; do sleep 0.05; done\necho "Port $(cat lost) is not open on localhost (127.0.0.1), could not start Authentication Emulator."\nexit 1`,
    });
    const { auth } = ports();
    await holdPort(t, auth);
    fs.writeFileSync(at('lost'), String(auth));
    await t.waitFor(() => assert.ok(wrote('port-wait'), run.output()), { timeout: SPAWN_TIMEOUT, interval: 20 });

    run.child.kill('SIGTERM');
    await run.done;

    assert.strictEqual(boots().length, 1, `one firebase, and none after the stop\n${run.output()}`);
  });

  test('a boot that answers the stop with exit 1, one of its ports held by a stranger, is not booted again', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, boots, ports } = await bootingVerb(t, ['emulator', '--no-https', '--no-seed'], {
      firebase: "trap 'exit 1' TERM\necho 'the stand-in is booting'\nwhile :; do sleep 0.05; done",
    });
    await holdPort(t, ports().firestore);

    run.child.kill('SIGTERM');
    await run.done;

    assert.strictEqual(boots().length, 1, `one firebase, and none after the stop\n${run.output()}`);
  });
});

describe('a firebase that dies before it is ready', { skip: process.platform === 'win32' && 'no process groups on Windows' }, () => {
  const IDLE = ['emulator', '--no-https', '--no-seed'];
  // What firebase-tools logs when an emulator whose port it picked itself, Eventarc's say, loses that port to another stack
  const LOST_TO_A_STACK = '[debug] Error: listen EADDRINUSE: address already in use 127.0.0.1:9300\n    at Server.setupListenHandle [as _listen2] (node:net:2390:16)\n';

  // What the Firestore jar writes to its own log when it dies of `exception`, as its v1.22.0 prints it
  const jarLog = (exception) => `Dec 13, 2026 10:27:00 PM com.google.cloud.datastore.emulator.firestore.CloudFirestore main
SEVERE: Exiting due to unexpected exception.
${exception}
\tat com.google.cloud.datastore.emulator.firestore.CloudFirestore.main(CloudFirestore.java:101)
`;
  const BIND_LOST = 'java.net.BindException: Address already in use';
  // What java prints at every start while its options variables are set, here with an option that names an error class
  const JAVA_OPTIONS_LINES = `NOTE: Picked up JDK_JAVA_OPTIONS: -XX:+ExitOnOutOfMemoryError
Picked up JAVA_TOOL_OPTIONS: -XX:+ExitOnOutOfMemoryError
`;

  // A firebase whose first boot ends as `death` says, and whose next one comes up
  const diesOnce = (death) => `echo 'the stand-in is booting'
if [ "$(wc -l < boots)" -eq 1 ]; then
  ${death}
fi
echo 'All emulators ready!'
while :; do sleep 0.05; done`;

  test('leaves no jar it had started, and is not booted again around that jar', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, boots, jars } = await bootingVerb(t, IDLE, { firebase: withJar('process.exit(1);') });
    const { status } = await run.done;

    assert.ok(jars().length > 0, run.output());
    assert.deepStrictEqual(jars().filter(alive), [], `every jar is gone\n${run.output()}`);
    assert.strictEqual(boots().length, 1, `its own jar is no port lost to another stack\n${run.output()}`);
    assert.strictEqual(status, 1, run.output());
  });

  test('on a port another stack bound first, that only its debug log names, is booted once more', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, boots } = await bootingVerb(t, IDLE, {
      firebase: diesOnce(`echo 'Error: An unexpected error has occurred.'
  printf '%s' '${LOST_TO_A_STACK}' >> firebase-debug.log
  exit 2`),
    });
    await t.waitFor(() => assert.match(run.output(), /Emulator ready/), { timeout: SPAWN_TIMEOUT, interval: 50 });

    assert.match(run.output(), /Port 9300 was taken while the stack came up/);
    assert.strictEqual(boots().length, 2, run.output());
  });

  test('on a port its Firestore jar could not bind, that only the jar\'s log says, is booted once more off it', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, boots, ports } = await bootingVerb(t, IDLE, {
      firebase: diesOnce(`printf '%s' '${jarLog(BIND_LOST)}' > firestore-debug.log\n  exit 1`),
    });
    await t.waitFor(() => assert.match(run.output(), /Emulator ready/), { timeout: SPAWN_TIMEOUT, interval: 50 });

    const [, lost] = /Port (\d+) \(firestore\) was taken while the stack came up/.exec(run.output()) ?? assert.fail(run.output());
    assert.notStrictEqual(ports().firestore, Number(lost), 'the stack that came up is off the lost port');
    assert.strictEqual(boots().length, 2, run.output());
  });

  test('on a port its Firestore jar could not bind, more faults logged after that one, is booted once more', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const later = 'java.lang.IllegalStateException: the server never started\n'.repeat(5);
    const { run, boots } = await bootingVerb(t, IDLE, {
      firebase: diesOnce(`printf '%s' '${jarLog(BIND_LOST)}${later}' > firestore-debug.log\n  exit 1`),
    });
    // Either the second boot comes up, or the verb gives the first one up and ends
    await t.waitFor(() => assert.match(run.output(), /Emulator ready|Emulator boot failed|emulator logged:/), { timeout: SPAWN_TIMEOUT, interval: 50 });

    assert.match(run.output(), /Port \d+ \(firestore\) was taken while the stack came up/);
    assert.strictEqual(boots().length, 2, run.output());
  });

  test('on a port a stranger holds, its Firestore log naming only the java options it picked up, is booted once more', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, boots, at, ports } = await bootingVerb(t, IDLE, {
      firebase: diesOnce(`while [ ! -e held ]; do sleep 0.05; done
  printf '%s' '${JAVA_OPTIONS_LINES}' > firestore-debug.log
  exit 1`),
    });
    const lost = ports().firestore;
    await holdPort(t, lost);
    fs.writeFileSync(at('held'), '');
    // Either the second boot comes up, or the verb gives the first one up and ends
    await t.waitFor(() => assert.match(run.output(), /Emulator ready|Emulator boot failed|emulator logged:/), { timeout: SPAWN_TIMEOUT, interval: 50 });

    assert.match(run.output(), new RegExp(`Port ${lost} \\(firestore\\) was taken while the stack came up`));
    assert.strictEqual(boots().length, 2, run.output());
  });

  test('of another fault in its Firestore jar is not booted again, and says what the jar\'s log says', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, boots } = await bootingVerb(t, IDLE, {
      firebase: `echo 'the stand-in is booting'\nprintf '%s' '${jarLog('java.io.FileNotFoundException: firestore.rules (No such file or directory)')}' > firestore-debug.log\nexit 1`,
    });
    const { status } = await run.done;

    assert.match(run.output(), /firestore emulator logged:\s+SEVERE: Exiting due to unexpected exception\.\s+java\.io\.FileNotFoundException: firestore\.rules \(No such file or directory\)/);
    assert.doesNotMatch(run.output(), /CloudFirestore\.java/, 'the stack frames stay in the log');
    assert.strictEqual(boots().length, 1, run.output());
    assert.strictEqual(status, 1, run.output());
  });

  test('on a fault in its config fails at once with its own message, whatever an earlier run left in the debug logs', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, boots } = await bootingVerb(t, IDLE, {
      files: { 'firebase-debug.log': LOST_TO_A_STACK, 'firestore-debug.log': jarLog(BIND_LOST) },
      firebase: "echo 'the stand-in is booting'\necho 'Error: Invalid project configuration'\nexit 1",
    });
    const { status } = await run.done;

    assert.match(run.output(), /Invalid project configuration/);
    assert.strictEqual(boots().length, 1, run.output());
    assert.strictEqual(status, 1, run.output());
  });
});

describe('an emulator that ends by itself once it is up', { skip: process.platform === 'win32' && 'no process groups on Windows' }, () => {
  for (const code of [3, 0]) {
    test(`with ${code}, the command answers ${code}`, { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
      const { run } = await bootingVerb(t, ['emulator', '--no-https', '--no-seed'], {
        firebase: `echo 'the stand-in is booting'\necho 'All emulators ready!'\nsleep 0.5\nexit ${code}`,
      });
      const { status } = await run.done;

      assert.match(run.output(), /Emulator ready/);
      assert.strictEqual(status, code, run.output());
    });
  }
});
