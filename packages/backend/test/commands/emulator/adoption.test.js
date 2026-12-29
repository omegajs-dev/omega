/**
 * Test: the adopt-or-bump decision for an already-running emulator. A listener
 * on the functions port is no proof it is OUR emulator: with another brand's
 * stack up, the run must boot its own on bumped ports rather than adopt a
 * FOREIGN one. The decision is pure (port evidence + two project ids), and the
 * identity READ below it takes real files and real pids, since firebase-tools
 * publishes the running hub's identity as a FILE. The bump itself is the
 * emulator's own machinery, exercised by every emulator-backed suite. The last
 * cases are the verb's own: it joins the emulator an `npm start` published, and
 * leaves the one of another test run alone.
 */
const path = require('path');
const { spawnSync } = require('child_process');
const jetpack = require('fs-jetpack');

const { CLASSIC_PORTS } = require('../../../dist/vendor/config/ports.js');
const assert = require('node:assert/strict');
const { describe, test, freePorts, suiteTimeout, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

const { decideEmulatorAdoption, readHubLocatorProjectId } = require('../../../dist/cli/utils/emulator-adoption.js');
const { readTestMode, writeTestMode } = require('../../../dist/test/utils/test-mode-file.js');
const { EMULATORS, backendTarget, emulatorsOn, holdPort, runVerb, MARK_SUITE } = require('../../lib/_backend-target.js');
const { distFile, firebaseScript, standInTools, changedCli } = require('../../lib/_firebase-stand-in.js');

// Six cases run a verb, at three spawns each, so a case ends on its own verdict first
suiteTimeout(1_140_000);

const OURS = 'demo-sandbox-brand';
const THEIRS = 'demo-other-brand';

const HUB_PORT = CLASSIC_PORTS.hub;

// The locator firebase-tools writes to os.tmpdir() while a hub is up: the
// REAL shape, copied from `${os.tmpdir()}/hub-demo-sandbox-brand.json` of a
// booted sandbox emulator.
function locator(port, pid) {
  return {
    version: '15.24.0',
    origins: [`http://127.0.0.1:${port}`, `http://[::1]:${port}`],
    pid: pid,
  };
}

// A REAL dead pid — a process that ran and exited — so "is this pid alive"
// answers for real instead of against an invented number.
function deadPid() {
  return spawnSync('true').pid;
}

// Each case gets its own tmp dir: these are fixtures for ONE read, and a
// leftover locator would answer a later case's question.
async function withTmpDir(fn) {
  const dir = jetpack.tmpDir().path();

  try {
    return await fn(dir);
  } finally {
    jetpack.remove(dir);
  }
}

describe('omega test adopt-or-bump decision for a running emulator', () => {
  test('a-free-port-means-boot-our-own', async () => {
    const decision = decideEmulatorAdoption({
      portInUse: false,
      runningProjectId: null,
      expectedProjectId: OURS,
    });

    assert.strictEqual(decision.adopt, false);
    assert.strictEqual(decision.reason, 'no-emulator');
  });

  test('our-own-emulator-is-adopted', async () => {
    const decision = decideEmulatorAdoption({
      portInUse: true,
      runningProjectId: OURS,
      expectedProjectId: OURS,
    });

    assert.strictEqual(decision.adopt, true);
    assert.strictEqual(decision.reason, 'project-match');
  });

  test('another-brands-emulator-is-never-adopted', async () => {
    // The reported case: the omega playground's emulator on the classic
    // ports while the run belongs to a different project.
    const decision = decideEmulatorAdoption({
      portInUse: true,
      runningProjectId: THEIRS,
      expectedProjectId: OURS,
    });

    assert.strictEqual(decision.adopt, false);
    assert.strictEqual(decision.reason, 'project-mismatch');
    assert.strictEqual(decision.runningProjectId, THEIRS, 'the decision names the incumbent so the log can too');
  });

  test('our-own-live-ports-file-is-proof-on-its-own', async () => {
    // This project's .temp/ports.json is written by OUR emulator and only
    // survives while its writer is alive. It is the proof that holds when
    // the hub on the port we read names another project.
    const decision = decideEmulatorAdoption({
      portInUse: true,
      ownsPortsFile: true,
      runningProjectId: THEIRS,
      expectedProjectId: OURS,
    });

    assert.strictEqual(decision.adopt, true);
    assert.strictEqual(decision.reason, 'ports-file');
  });

  test('the-stack-of-another-test-run-is-never-adopted-though-its-project-is-ours', () => {
    const decision = decideEmulatorAdoption({
      portInUse: true,
      testRun: true,
      runningProjectId: OURS,
      expectedProjectId: OURS,
    });

    assert.deepStrictEqual([decision.adopt, decision.reason], [false, 'test-run']);
  });

  test('an-unidentifiable-listener-is-never-adopted', async () => {
    // Identity unreadable (no hub answer, no metadata): something is on the
    // port but nothing proves it is ours. Booting our own on bumped ports
    // costs a boot; adopting a stranger costs the whole run.
    const decision = decideEmulatorAdoption({
      portInUse: true,
      runningProjectId: null,
      expectedProjectId: OURS,
    });

    assert.strictEqual(decision.adopt, false);
    assert.strictEqual(decision.reason, 'unidentified');
  });

  test('a-run-with-no-project-id-of-its-own-cannot-claim-a-match', async () => {
    // Nothing to compare against is not evidence of ownership.
    const decision = decideEmulatorAdoption({
      portInUse: true,
      runningProjectId: OURS,
      expectedProjectId: null,
    });

    assert.strictEqual(decision.adopt, false);
    assert.strictEqual(decision.reason, 'unidentified');
  });

  // ─── the identity read the decision runs on ───
  test('the-hub-locator-file-names-the-running-project', async () => {
    // The identity firebase-tools actually publishes is this file: the hub's
    // GET /emulators never returns a `projectId` (the body is a map of
    // emulator → listen info), so asking it answers null for every emulator.
    await withTmpDir(async (dir) => {
      jetpack.write(path.join(dir, `hub-${OURS}.json`), locator(HUB_PORT, process.pid));

      assert.strictEqual(readHubLocatorProjectId(HUB_PORT, dir), OURS);
    });
  });

  test('a-stack-omega-booted-publishes-its-locator-in-its-own-temp-folder-and-is-still-named', async () => {
    await withTmpDir(async (dir) => {
      jetpack.write(path.join(dir, 'oemu-a1B2c3', `hub-${OURS}.json`), locator(HUB_PORT, process.pid));
      assert.strictEqual(readHubLocatorProjectId(HUB_PORT, dir), OURS);

      jetpack.write(path.join(dir, `hub-${THEIRS}.json`), locator(HUB_PORT, process.pid));
      assert.strictEqual(readHubLocatorProjectId(HUB_PORT, dir), null, 'one more live claim beside it is ambiguous');
    });
  });

  test('a-locator-published-on-another-port-is-a-different-hub', async () => {
    // A bumped run's hub is a hub, just not the one on the port we probed.
    await withTmpDir(async (dir) => {
      jetpack.write(path.join(dir, `hub-${THEIRS}.json`), locator(4401, process.pid));

      assert.strictEqual(readHubLocatorProjectId(HUB_PORT, dir), null);
    });
  });

  test('a-crashed-runs-leftover-locator-proves-nothing', async () => {
    // firebase-tools does not always clean the file up. A dead pid is the
    // tell: the file names a hub that is gone, so whatever holds the port
    // now is somebody else and stays unidentified.
    await withTmpDir(async (dir) => {
      jetpack.write(path.join(dir, `hub-${OURS}.json`), locator(HUB_PORT, deadPid()));

      assert.strictEqual(readHubLocatorProjectId(HUB_PORT, dir), null);
    });
  });

  test('two-live-candidates-for-one-port-are-ambiguous', async () => {
    // A stale file whose pid got RECYCLED reads as live. With two live
    // claims on one port at most one is true and nothing says which, so
    // answering "ours" there could adopt another project's stack.
    await withTmpDir(async (dir) => {
      jetpack.write(path.join(dir, `hub-${OURS}.json`), locator(HUB_PORT, process.pid));
      jetpack.write(path.join(dir, `hub-${THEIRS}.json`), locator(HUB_PORT, process.pid));

      assert.strictEqual(readHubLocatorProjectId(HUB_PORT, dir), null);
    });
  });

  test('no-locator-or-an-unreadable-one-is-unproven-never-ours', async () => {
    // The safe fall-through: every unreadable case answers null, which the
    // decision reads as "unidentified" and boots on bumped ports.
    await withTmpDir(async (dir) => {
      assert.strictEqual(readHubLocatorProjectId(HUB_PORT, dir), null, 'an empty tmp dir');

      jetpack.write(path.join(dir, `hub-${OURS}.json`), 'not json at all');
      jetpack.write(path.join(dir, `hub-${THEIRS}.json`), { version: '15.24.0' });

      assert.strictEqual(readHubLocatorProjectId(HUB_PORT, dir), null, 'a malformed locator');
      assert.strictEqual(readHubLocatorProjectId(HUB_PORT, path.join(dir, 'nope')), null, 'a missing tmp dir');
    });
  });

  test('the-locator-file-name-is-the-project-id-verbatim', async () => {
    // Project ids carry dots and dashes; the name is everything between
    // `hub-` and `.json`, never a truncation at the first separator.
    await withTmpDir(async (dir) => {
      jetpack.write(path.join(dir, 'hub-my.brand-staging.json'), locator(HUB_PORT, process.pid));
      jetpack.write(path.join(dir, 'unrelated-tool.json'), locator(HUB_PORT, process.pid));

      assert.strictEqual(readHubLocatorProjectId(HUB_PORT, dir), 'my.brand-staging');
    });
  });
});

// What `npm start` and a test run each publish their ports in, below the target
const OF_NPM_START = '.temp/ports.json';
const OF_A_TEST_RUN = '.temp/ports-test.json';

const JOINED = 'Running tests against EXISTING emulator';

// A `firebase` that keeps the test ports file as its boot finds it, and dies there
const DIES_AT_BOOT = firebaseScript(`[ "$1" = "emulators:start" ] || exit 0
cp ${OF_A_TEST_RUN} at-boot.json
exit 1
`);

/** A ports file as a stack that is up publishes it, this process standing in for that stack. */
function published(ports) {
  return JSON.stringify({ ports, pid: process.pid, startedAt: new Date().toISOString() });
}

/** The free ports of a whole stack, something on each that `held` names. */
async function stackPorts(t, ...held) {
  const ports = await freePorts([...EMULATORS, 'hub']);
  for (const name of held) t.after(await holdPort(ports[name]));

  return ports;
}

/** `omega test` in `dir` as a person types it, the verb alone knowing that it is a test. `cli` is the CLI file, the package's own by default. */
function typedRun(dir, { cli, ...env } = {}) {
  return runVerb(dir, [], { cli, env: { OMEGA_TEST_PORTS: undefined, ...env }, timeout: SPAWN_TIMEOUT * 2 });
}

/** typedRun on a machine whose `firebase` is DIES_AT_BOOT, so a stack it starts is one it only began, with `change` run in the verb first. */
function typedRunThatBoots(dir, change = '') {
  const { bin, PATH } = standInTools(DIES_AT_BOOT);
  const cli = path.join(bin, 'cli.js');
  jetpack.write(cli, changedCli(change));

  return typedRun(dir, { cli, PATH });
}

// Something is on the functions port alone, so a joined run ends at its first request, with no emulator to boot.
describe('omega test in a brand whose npm start is up', () => {
  test('it-joins-the-emulator-that-run-published-and-leaves-its-ports-file-as-it-was', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const ofNpmStart = published(await stackPorts(t, 'functions'));
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE, [OF_NPM_START]: ofNpmStart });

    const { output } = await typedRun(dir);

    assert.ok(output.includes(JOINED), output);
    assert.strictEqual(jetpack.read(path.join(dir, OF_NPM_START)), ofNpmStart);
  });

  test('it-joins-that-one-with-a-test-run-up-too-and-ends-the-extended-mode-an-earlier-run-left-there', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const ports = await stackPorts(t, 'functions');
    const dir = backendTarget({
      'test/mark.test.js': MARK_SUITE,
      [OF_NPM_START]: published(ports),
      [OF_A_TEST_RUN]: published(await stackPorts(t, 'functions')),
    });
    const env = { OMEGA_HUB_PORT: String(ports.hub) };
    writeTestMode(dir, { TEST_EXTENDED_MODE: 'true' }, { env });

    const { output } = await typedRun(dir);

    assert.ok(output.includes(JOINED), output);
    assert.ok(output.includes(`Hosting: http://127.0.0.1:${ports.hosting}`), output);
    assert.strictEqual(readTestMode(dir, { env }).env.TEST_EXTENDED_MODE, '');
  });
});

describe('omega test beside another test run of the same target', () => {
  test('it-starts-a-stack-of-its-own-and-says-why', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const ports = await stackPorts(t, 'functions');
    // Its usual ports are free ones, or a developer's stack on the real usual ones is what the run would name.
    // The target check that puts those back in firebase.json is off.
    const dir = backendTarget({
      'test/mark.test.js': MARK_SUITE,
      'firebase.json': JSON.stringify({ emulators: emulatorsOn(await stackPorts(t)) }),
      [OF_A_TEST_RUN]: published(ports),
    });

    const { output } = await typedRunThatBoots(dir, `require(${distFile('cli/commands/setup-tests/emulator-config.js')}).prototype.run = async () => true;`);

    assert.strictEqual(output.includes(JOINED), false, output);
    assert.ok(output.includes(`Another test run of this project is up (hosting ${ports.hosting}), with a database of its own: starting one for this run.`), output);
    assert.strictEqual(jetpack.exists(path.join(dir, 'at-boot.json')), 'file', `its firebase was started\n${output}`);
  });

  test('the-ports-file-that-run-published-stays-as-it-was-while-the-stack-starts-and-once-it-ended', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    // An end-to-end run on its way up: it has published its ports, and answers on none of them yet
    const ofThatRun = published(await stackPorts(t));
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE, [OF_A_TEST_RUN]: ofThatRun });

    const { output } = await typedRunThatBoots(dir);

    assert.strictEqual(jetpack.read(path.join(dir, 'at-boot.json')), ofThatRun, output);
    assert.strictEqual(jetpack.read(path.join(dir, OF_A_TEST_RUN)), ofThatRun, output);
  });

  test('so-does-the-one-of-a-run-that-publishes-it-while-this-stack-already-starts', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const late = published(await stackPorts(t));
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE, 'late.json': late });

    // In the place of the computer's orphan reap, which a start does after its first look and ahead of its own ports
    const { output } = await typedRunThatBoots(dir, `require(${distFile('cli/commands/emulator.js')}).prototype.reapMachineOrphans = async () => {
  require('node:fs').cpSync('late.json', '${OF_A_TEST_RUN}');
};`);

    assert.strictEqual(jetpack.read(path.join(dir, 'at-boot.json')), late, output);
    assert.strictEqual(jetpack.read(path.join(dir, OF_A_TEST_RUN)), late, output);
  });

  test('a-port-that-its-config-pins-and-that-run-has-ends-it-with-1-naming-the-pin', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    const ports = await stackPorts(t, 'functions', 'auth');
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE, [OF_A_TEST_RUN]: published(ports) }, { ports: { auth: ports.auth } });

    const { status, output } = await typedRunThatBoots(dir);

    assert.ok(output.includes(`Port ${ports.auth} (pinned via config ports.auth) is already in use`), output);
    assert.strictEqual(status, 1, output);
  });
});
