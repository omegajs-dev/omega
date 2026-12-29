/**
 * The emulator boot's port handling:
 *
 *   1. The sweeps map a port to a pid with `lsof`, which stats every mounted
 *      filesystem before it answers (seconds per call against an smbfs Time
 *      Machine volume). A free port cannot have a holder, so the lookup sits
 *      behind a bind probe and only a HELD port is ever looked up.
 *   2. A boot whose plan cannot work says so before it spawns firebase,
 *      naming the ports somebody else holds, instead of stalling until the
 *      ready timeout expires.
 */

const net = require('net');
const os = require('os');
const EmulatorCommand = require('../../../dist/cli/commands/emulator.js');
const { loadEmulatorPorts } = require('../../../dist/cli/commands/setup-tests/emulator-config.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureConsole } = require('@omega.js/backend/test');

// A command instance needs nothing from the project to sweep ports.
function makeCommand() {
  const command = new EmulatorCommand({ firebaseProjectPath: os.tmpdir(), argv: {}, options: {} });
  command.log = () => {};
  return command;
}

describe('Emulator port preflight and the gated port sweep', () => {
  test('the-shutdown-sweep-is-gated-the-same-way', async () => {
    const command = makeCommand();
    const lookedUp = [];

    await command.terminateOrphanedEmulatorProcesses({ functions: 5001, firestore: 8080, hub: 4400, https: 5002 }, { pids: [], projectId: null }, {
      isFree: async (port) => port !== 4400,
      listPids: (port) => {
        lookedUp.push(port);
        return [];
      },
    });

    assert.deepStrictEqual(lookedUp, [4400], 'the hub port was the only one held, so it was the only lookup');
  });

  test('held-ports-are-the-only-ones-the-probe-reports', async () => {
    const held = await EmulatorCommand.heldPorts([5001, 8080, 5001], async (port) => port === 5001);

    assert.deepStrictEqual(held, [8080], 'free ports drop out and duplicates collapse');
    assert.deepStrictEqual(await EmulatorCommand.heldPorts([5001, 8080], async () => true), [], 'an all-clear sweep has nothing to look up');
  });

  test('the-plan-is-every-port-the-child-will-bind-with-the-resolved-values-winning', async () => {
    const planned = EmulatorCommand.plannedEmulatorPorts(
      { auth: 9099, functions: 5001, dataconnect: 9399, ui: 4050 },
      { auth: 9100, functions: 5001, https: 5002 },
    );

    assert.deepStrictEqual(planned, [
      { name: 'auth', port: 9100 },
      { name: 'functions', port: 5001 },
      { name: 'dataconnect', port: 9399 },
      { name: 'ui', port: 4050 },
    ], 'a bumped port replaces its declared value, an unmanaged declared port stays, and https (this process own proxy) is out');
  });

  test('a-held-port-fails-the-boot-with-a-report-naming-it', async () => {
    const planned = [{ name: 'auth', port: 9099 }, { name: 'pubsub', port: 8085 }];
    let threw = null;

    try {
      await EmulatorCommand.assertPlannedPortsFree(planned, async (port) => port !== 8085);
    } catch (error) {
      threw = error;
    }

    assert.ok(threw, 'a held port must stop the boot instead of stalling until the ready timeout');
    assert.match(threw.message, /8085/, 'the report names the held port');
    assert.match(threw.message, /pubsub/, 'the report names the emulator that wanted it');
    assert.ok(!/9099/.test(threw.message), 'a free port is not reported as a blocker');
    assert.match(threw.message, /omega dev/, 'the report says which other dev stack to stop');
  });

  test('an-all-clear-plan-proceeds', async () => {
    const planned = [{ name: 'auth', port: 9099 }, { name: 'pubsub', port: 8085 }];
    let threw = null;

    try {
      await EmulatorCommand.assertPlannedPortsFree(planned, async () => true);
    } catch (error) {
      threw = error;
    }

    assert.strictEqual(threw, null, 'nothing holds a planned port, so the boot proceeds');
  });

  test('a-folder-with-no-firebase-json-plans-the-classic-ports-and-warns-about-nothing', (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const { auth, functions, firestore } = loadEmulatorPorts(mkTmp('omega-no-firebase-json-'));

    assert.deepStrictEqual({ auth, functions, firestore }, { auth: 9099, functions: 5001, firestore: 8080 });
    assert.deepStrictEqual(lines, []);
  });

  test('the-emulator-running-check-reads-a-real-listener-without-shelling-out', async () => {
    const server = net.createServer();
    const port = await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });

    const command = makeCommand();

    assert.strictEqual(await command.isPortInUse(port), true, 'a live listener reads as in use');

    await new Promise((resolve) => server.close(resolve));

    assert.strictEqual(await command.isPortInUse(port), false, 'the released port reads as free');
  });
});
