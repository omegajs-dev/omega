/**
 * Test: the adopt-or-bump decision for an already-running emulator. A listener
 * on the functions port is no proof it is OUR emulator: with another brand's
 * stack up, the run must boot its own on bumped ports rather than adopt a
 * FOREIGN one. The decision is pure (port evidence + two project ids), and the
 * identity READ below it takes real files and real pids, since firebase-tools
 * publishes the running hub's identity as a FILE. The bump itself is the
 * emulator's own machinery, exercised by every emulator-backed suite. The last
 * case is the verb's own: it finds the emulator an `npm start` published.
 */
const path = require('path');
const { spawnSync } = require('child_process');
const jetpack = require('fs-jetpack');

const { CLASSIC_PORTS } = require('../../../dist/vendor/config/ports.js');
const assert = require('node:assert/strict');
const { describe, test, freePorts, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

const { decideEmulatorAdoption, readHubLocatorProjectId } = require('../../../dist/cli/utils/emulator-adoption.js');
const { EMULATORS, backendTarget, holdPort, runVerb, MARK_SUITE } = require('../../lib/_backend-target.js');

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

describe('omega test in a brand whose npm start is up', () => {
  test('it-joins-the-emulator-that-run-published-and-leaves-its-ports-file-as-it-was', { timeout: SPAWN_TIMEOUT * 3 }, async (t) => {
    // Something is on the functions port alone, so the joined run ends at its first request, with no emulator to boot.
    const ports = await freePorts(EMULATORS);
    t.after(await holdPort(ports.functions));
    const published = JSON.stringify({ ports, pid: process.pid, startedAt: new Date().toISOString() });
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE, '.temp/ports.json': published });

    // The verb as a person types it: it alone knows that it is a test.
    const { output } = await runVerb(dir, [], { env: { OMEGA_TEST_PORTS: undefined }, timeout: SPAWN_TIMEOUT * 2 });

    assert.ok(output.includes('Running tests against EXISTING emulator'), output);
    assert.strictEqual(jetpack.read(path.join(dir, '.temp', 'ports.json')), published);
  });
});
