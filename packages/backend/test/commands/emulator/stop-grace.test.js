/**
 * Test: the recorded-process stop path waits a second grace after it forces a
 * jar, before it moves on to the orphan sweep and the port wait.
 *
 * Run (from packages/backend): npm test -- test/commands/emulator/stop-grace.test.js
 *
 * The jar is a REAL detached process that ignores the ask, so only the force
 * ends it; its command line is the fixture firestore jar. A forced child stays
 * a zombie until this process collects it, which only a wait lets happen: the
 * sweep finding the child's exit already seen is the proof the wait came first.
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const jetpack = require('fs-jetpack');

const EmulatorCommand = require('../../../dist/cli/commands/emulator.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

const OURS = 'demo-sandbox-brand';
const FIRESTORE_JAR = `java -jar cloud-firestore-emulator-v1.21.0.jar --host 127.0.0.1 --port 8080 --project_id ${OURS}`;

// Writes `ready` once its handler is set, then `term` for each ask it ignores. One
// line, so the process table reads its command line as one row.
const DEAF_JAR = "const fs = require('fs'); process.on('SIGTERM', () => fs.appendFileSync(process.argv[1], 'term ')); fs.writeFileSync(process.argv[1], 'ready '); setInterval(() => {}, 60000);";

const NO_SHARED_SWEEP = { sweepShared: false };

/** An emulator command on a throwaway project whose pid record names `pids`. */
function commandWithRecord(projectDir, pids) {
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

describe('emulator stop path: the second grace after a force', () => {
  test('a-forced-jar-is-waited-out-before-the-sweep-and-the-port-wait', async (t) => {
    const projectDir = mkTmp('omega-stop-grace-');
    const state = path.join(projectDir, 'jar-state.txt');
    const jar = spawn(process.execPath, ['-e', DEAF_JAR, state, ...FIRESTORE_JAR.split(' ')], { detached: true, stdio: 'ignore' });
    const server = net.createServer();

    try {
      await t.waitFor(async () => {
        const written = await jetpack.read(state);
        assert.ok(written);
      }, { timeout: SPAWN_TIMEOUT });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = server.address().port;

      const { command } = commandWithRecord(projectDir, [jar.pid]);
      const atSweep = [];

      // The sweep stands in as the step that frees the held port; what is under
      // test is what the stop path already saw of the jar when it got here.
      command.terminateOrphanedEmulatorProcesses = () => {
        atSweep.push({
          asked: String(jetpack.read(state)).includes('term'),
          collected: jar.signalCode !== null || jar.exitCode !== null,
        });
        server.close();
      };

      await command.terminateRecordedEmulatorProcesses({ hosting: port }, NO_SHARED_SWEEP);

      assert.strictEqual(atSweep.length > 0, true, 'the stop path reached its orphan sweep');
      assert.strictEqual(atSweep[0].asked, true, 'the jar was asked before the sweep');
      assert.strictEqual(atSweep[0].collected, true, 'the forced jar was waited out before the sweep and the port wait');
      assert.strictEqual(jar.signalCode, 'SIGKILL', 'the jar ended on the force');
    } finally {
      server.close();
      try { process.kill(jar.pid, 'SIGKILL'); } catch (e) { /* already gone */ }
      jetpack.remove(projectDir);
    }
  });
});
