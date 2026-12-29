/**
 * Test: a boot beside another brand's or another of its own target, the files it hands its
 * firebase, a stop that lands while the emulator still boots, a boot that loses a port or
 * dies, and an emulator that ends by itself.
 * The real verb in a process of its own over a scratch target, its ports its own
 * and `firebase` a stand-in. The spawn, the process groups, the pid record, the
 * sweep and the ports are real; the machine-wide orphan reap and the framework
 * watch, which reach past the target, stand down.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, start, alive, freePorts, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { EMULATORS, backendTarget, holdPort, emulatorsOn, childEnv, MARK_SUITE } = require('../../lib/_backend-target.js');
const { distFile, firebaseScript, standInTools, changedCli } = require('../../lib/_firebase-stand-in.js');
const { isPortFree } = require('../../../dist/vendor/config/index.js');
const { STOP_GRACE_MS } = require('../../../dist/vendor/devkit/process-tree.js');

const TEST_MODE_FILE = require.resolve('../../../dist/test/utils/test-mode-file.js');
const { writeTestMode } = require(TEST_MODE_FILE);

// The verb's CLI. It writes `port-wait` once a teardown has only its ports left to wait on, and `swept` once a whole sweep,
// held up for SWEEP_MS first, has ended.
const CLI = changedCli(`const fs = require('node:fs');
const emulator = require(${distFile('cli/commands/emulator.js')}).prototype;
require(${distFile('cli/commands/watch.js')}).prototype.startBackground = () => null;
emulator.reapMachineOrphans = async () => {};
const { terminateRecordedEmulatorProcesses: sweep, terminateOrphanedEmulatorProcesses: orphans } = emulator;
emulator.terminateOrphanedEmulatorProcesses = async function (...args) {
  await orphans.apply(this, args);
  fs.writeFileSync('port-wait', '');
};
emulator.terminateRecordedEmulatorProcesses = async function (...args) {
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.SWEEP_MS)));
  const held = await sweep.apply(this, args);
  fs.writeFileSync('swept', '');
  return held;
};`);

// What every stand-in does first: answer nothing to any command but a boot, then name its pid, one line per boot.
const FIREBASE = (body) => firebaseScript(`[ "$1" = "emulators:start" ] || exit 0
echo $$ >> boots
${body}
`);

// Where a boot on the ports of tests publishes them.
const PORTS_FILE = '.temp/ports-test.json';

// The jar a boot got as far as: in a process group of its own, named as firebase-tools names one, on the port it was given.
const JAR = `const { ports } = JSON.parse(require('node:fs').readFileSync('${PORTS_FILE}', 'utf8'));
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

// `omega emulator` with nothing beside the stack
const IDLE = ['emulator', '--no-https', '--no-seed'];

// What a java emulator writes to its own log when it dies of `exception`, as Firestore's v1.22.0 prints it
const jarLog = (exception) => `Dec 13, 2026 10:27:00 PM com.google.cloud.datastore.emulator.firestore.CloudFirestore main
SEVERE: Exiting due to unexpected exception.
${exception}
\tat com.google.cloud.datastore.emulator.firestore.CloudFirestore.main(CloudFirestore.java:101)
`;
const BIND_LOST = 'java.net.BindException: Address already in use';

// A firebase whose first boot does what `first` says ahead of its ready line, and whose next one comes up
const firstBoot = (first) => `echo 'the stand-in is booting'
if [ "$(wc -l < boots)" -eq 1 ]; then
  ${first}
fi
echo 'All emulators ready!'
while :; do sleep 0.05; done`;

/**
 * A fresh target, its firebase.json naming `ports`, free ones of its own by default.
 * @param {{ports?: object, files?: object}} [options] - The ports by name, and more files of the target
 * @returns {Promise<string>} Its folder
 */
async function freshTarget({ ports, files = {} } = {}) {
  return backendTarget({
    'firebase.json': JSON.stringify({
      firestore: { rules: 'dist/firestore.rules' },
      emulators: emulatorsOn(ports ?? await freePorts(EMULATORS)),
    }),
    'test/ran.test.js': MARK_SUITE,
    'cli.js': CLI,
    ...files,
  });
}

/**
 * Start a verb over a target and wait until its first firebase is booting.
 * @param {object} t - The case; its end ends whatever of the run is left
 * @param {string[]} argv - The verb and its flags
 * @param {{firebase: string, target?: string, ports?: object, sweepMs?: number, files?: object}} options - The stand-in's body once it has named its pid,
 *   the target, a fresh one of `ports` and `files` by default, and how long each sweep is held up
 * @returns {Promise<{run: object, wrote: function(string): boolean, boots: function(): number[], jars: function(): number[], at: function(string): string, ports: function(): object}>} The run, its
 *   target's files, each firebase's pid and each jar's in boot order, and the ports the boot took by name, which a boot that has ended retracted
 */
async function bootingVerb(t, argv, { firebase, target, sweepMs = 0, ...fresh }) {
  const dir = target ?? await freshTarget(fresh);
  const { PATH } = standInTools(FIREBASE(firebase));

  const at = (name) => path.join(dir, name);
  const pidsIn = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8').split('\n').filter(Boolean).map(Number) : []);
  const [boots, jars] = [() => pidsIn('boots'), () => pidsIn('jars')];
  const run = start(process.execPath, ['cli.js', ...argv], {
    cwd: dir,
    env: childEnv({ PATH, SWEEP_MS: String(sweepMs), JAR }),
    detached: true,
    timeout: SPAWN_TIMEOUT * 2,
  });
  t.after(async () => {
    await run.end('SIGKILL');
    for (const pid of [...boots(), ...jars()]) if (alive(pid)) process.kill(pid, 'SIGKILL');
  });

  await t.waitFor(() => assert.match(run.output(), /the stand-in is booting/), { timeout: SPAWN_TIMEOUT, interval: 50 });
  return { run, boots, jars, at, wrote: (name) => fs.existsSync(at(name)), ports: () => JSON.parse(fs.readFileSync(at(PORTS_FILE), 'utf8')).ports };
}

describe('two brands whose firebase.json names the same ports', { skip: process.platform === 'win32' && 'no process groups on Windows' }, () => {
  test('share none when the second starts before the first has opened one', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    // A firebase that opens no port and stays until its run is ended
    const waiting = { firebase: "echo 'the stand-in is booting'\nexec tail -f /dev/null", ports: await freePorts(EMULATORS) };
    const first = await bootingVerb(t, IDLE, waiting);
    const second = await bootingVerb(t, IDLE, waiting);

    const taken = Object.values(first.ports());
    assert.deepStrictEqual(Object.entries(second.ports()).filter(([, port]) => taken.includes(port)), []);
  });
});

describe('the files a start hands its own firebase', { skip: process.platform === 'win32' && 'no process groups on Windows' }, () => {
  // A firebase that waits for `go` ahead of its config, and notes the ports in it beside the ones of its own environment
  const READS_LATE = `echo 'the stand-in is booting'
while [ ! -e go ]; do sleep 0.05; done
exec node -e '
  const fs = require("node:fs");
  const { auth, hub } = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf("--config") + 1], "utf8")).emulators;
  const { OMEGA_AUTH_PORT, OMEGA_HUB_PORT } = process.env;
  fs.appendFileSync("handed", JSON.stringify({ config: [auth.port, hub.port].map(String), own: [OMEGA_AUTH_PORT, OMEGA_HUB_PORT] }) + "\\n");
  process.exit(1);
' -- "$@"`;

  // A firebase that notes the mode a function of its stack finds as it loads
  const NOTES_THE_MODE = `echo 'the stand-in is booting'
exec node -e '
  const { readTestMode, applyEnvFromFile } = require(${JSON.stringify(TEST_MODE_FILE)});
  applyEnvFromFile(readTestMode(process.cwd(), { env: process.env }));
  require("node:fs").writeFileSync("mode", process.env.TEST_EXTENDED_MODE || "normal");
  process.exit(1);
'`;

  test('two starts of one target at once each hand their own ports', { timeout: SPAWN_TIMEOUT * 5 }, async (t) => {
    const target = await freshTarget();
    const first = await bootingVerb(t, ['test'], { target, firebase: READS_LATE });
    const second = await bootingVerb(t, ['test'], { target, firebase: READS_LATE });

    fs.writeFileSync(first.at('go'), '');
    await Promise.all([first.run.done, second.run.done]);

    const handed = fs.readFileSync(first.at('handed'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepStrictEqual(handed.map(({ config }) => config), handed.map(({ own }) => own));
    assert.strictEqual(new Set(handed.flatMap(({ own }) => own)).size, 4, `each has ports of its own\n${JSON.stringify(handed)}`);
  });

  for (const argv of [['test'], IDLE]) {
    test(`omega ${argv[0]} is in normal mode from its first function on, on the hub port an extended run had`, { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
      const ports = await freePorts([...EMULATORS, 'hub']);
      const target = await freshTarget({ ports });
      writeTestMode(target, { TEST_EXTENDED_MODE: 'true' }, { env: { OMEGA_HUB_PORT: String(ports.hub) } });

      const { run, at } = await bootingVerb(t, argv, { target, firebase: NOTES_THE_MODE });
      await run.done;

      assert.strictEqual(fs.readFileSync(at('mode'), 'utf8'), 'normal', run.output());
    });
  }
});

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
    t.after(await holdPort(auth));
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
    t.after(await holdPort(ports().firestore));

    run.child.kill('SIGTERM');
    await run.done;

    assert.strictEqual(boots().length, 1, `one firebase, and none after the stop\n${run.output()}`);
  });
});

describe('a firebase that dies before it is ready', { skip: process.platform === 'win32' && 'no process groups on Windows' }, () => {
  // What firebase-tools logs when one of its servers loses its port to another stack, here a port the boot did not name
  const LOST_TO_A_STACK = '[debug] Error: listen EADDRINUSE: address already in use 127.0.0.1:9300\n    at Server.setupListenHandle [as _listen2] (node:net:2390:16)\n';
  // What java prints at every start while its options variables are set, here with an option that names an error class
  const JAVA_OPTIONS_LINES = `NOTE: Picked up JDK_JAVA_OPTIONS: -XX:+ExitOnOutOfMemoryError
Picked up JAVA_TOOL_OPTIONS: -XX:+ExitOnOutOfMemoryError
`;

  test('leaves no jar it had started, and is not booted again around that jar', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, boots, jars } = await bootingVerb(t, IDLE, { firebase: withJar('process.exit(1);') });
    const { status } = await run.done;

    assert.ok(jars().length > 0, run.output());
    assert.deepStrictEqual(jars().filter(alive), [], `every jar is gone\n${run.output()}`);
    assert.strictEqual(boots().length, 1, `its own jar is no port lost to another stack\n${run.output()}`);
    assert.strictEqual(status, 1, run.output());
  });

  test('on a port another stack bound first, that only its debug log names, is booted once more', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    // It logs where firebase-tools does: at the path it is told, else beside where it was started
    const { run, boots } = await bootingVerb(t, IDLE, {
      firebase: firstBoot(`echo 'Error: An unexpected error has occurred.'
  printf '%s' '${LOST_TO_A_STACK}' >> "\${FIREBASE_DEBUG_PATH:-firebase-debug.log}"
  exit 2`),
    });
    await t.waitFor(() => assert.match(run.output(), /Emulator ready/), { timeout: SPAWN_TIMEOUT, interval: 50 });

    assert.match(run.output(), /Port 9300 was taken while the stack came up/);
    assert.strictEqual(boots().length, 2, run.output());
  });

  test('on a port its Firestore jar could not bind, that only the jar\'s log says, is booted once more off it', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, boots, ports } = await bootingVerb(t, IDLE, {
      firebase: firstBoot(`printf '%s' '${jarLog(BIND_LOST)}' > firestore-debug.log\n  exit 1`),
    });
    await t.waitFor(() => assert.match(run.output(), /Emulator ready/), { timeout: SPAWN_TIMEOUT, interval: 50 });

    const [, lost] = /Port (\d+) \(firestore\) was taken while the stack came up/.exec(run.output()) ?? assert.fail(run.output());
    assert.notStrictEqual(ports().firestore, Number(lost), 'the stack that came up is off the lost port');
    assert.strictEqual(boots().length, 2, run.output());
  });

  test('on a port its Firestore jar could not bind, more faults logged after that one, is booted once more', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const later = 'java.lang.IllegalStateException: the server never started\n'.repeat(5);
    const { run, boots } = await bootingVerb(t, IDLE, {
      firebase: firstBoot(`printf '%s' '${jarLog(BIND_LOST)}${later}' > firestore-debug.log\n  exit 1`),
    });
    // Either the second boot comes up, or the verb gives the first one up and ends
    await t.waitFor(() => assert.match(run.output(), /Emulator ready|Emulator boot failed|emulator logged:/), { timeout: SPAWN_TIMEOUT, interval: 50 });

    assert.match(run.output(), /Port \d+ \(firestore\) was taken while the stack came up/);
    assert.strictEqual(boots().length, 2, run.output());
  });

  test('on a port a stranger holds, its Firestore log naming only the java options it picked up, is booted once more', { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { run, boots, at, ports } = await bootingVerb(t, IDLE, {
      firebase: firstBoot(`while [ ! -e held ]; do sleep 0.05; done
  printf '%s' '${JAVA_OPTIONS_LINES}' > firestore-debug.log
  exit 1`),
    });
    const lost = ports().firestore;
    t.after(await holdPort(lost));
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
      files: { 'logs/firebase-debug.log': LOST_TO_A_STACK, 'firestore-debug.log': jarLog(BIND_LOST) },
      firebase: "echo 'the stand-in is booting'\necho 'Error: Invalid project configuration'\nexit 1",
    });
    const { status } = await run.done;

    assert.match(run.output(), /Invalid project configuration/);
    assert.strictEqual(boots().length, 1, run.output());
    assert.strictEqual(status, 1, run.output());
  });
});

describe('a firebase that says it is ready on a port it lost', { skip: process.platform === 'win32' && 'no process groups on Windows' }, () => {
  const LOSSES = {
    // Its Pub/Sub jar could not bind, which the jar's own log alone says
    pubsub: `printf '%s' '${jarLog(BIND_LOST)}' > pubsub-debug.log`,
    // Hosting took the port after its own, which it says in one piece with the ready line. The boot turns colour on,
    // and `node -p` would colour the number.
    hosting: `given=$(node -e 'process.stdout.write(String(JSON.parse(require("node:fs").readFileSync("${PORTS_FILE}", "utf8")).ports.hosting))')
  printf '✔  hosting[demo-runner]: Local server: http://127.0.0.1:%s\\n✔  All emulators ready!\\n' "$((given + 1))"`,
  };

  for (const [name, loss] of Object.entries(LOSSES)) {
    test(`is taken down and booted once more off its ${name} port`, { timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
      const { run, boots, ports } = await bootingVerb(t, IDLE, { firebase: firstBoot(loss) });
      await t.waitFor(() => assert.match(run.output(), /Emulator ready/), { timeout: SPAWN_TIMEOUT, interval: 50 });

      const [, lost] = new RegExp(`Port (\\d+) \\(${name}\\) was taken while the stack came up`).exec(run.output()) ?? assert.fail(run.output());
      assert.notStrictEqual(ports()[name], Number(lost), 'the stack that came up is off the lost port');
      assert.strictEqual(boots().length, 2, run.output());
      assert.strictEqual(alive(boots()[0]), false, 'the first firebase is gone');
    });
  }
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
