/**
 * The connect trap: a plain test run refuses every Node connection but to this
 * machine, and `--extended` and `--lane=` stand it down. The arm is
 * `installForPlainRun({ env })`, read here with an env of each case's own; the trap
 * lasts a process, so the case that arms this one comes last, and the preload file
 * is loaded by a child Node, the way a desktop launch loads it.
 *
 * Run: npm test -- test/runner/connect-trap.test.js
 */
const net = require('node:net');
const dns = require('node:dns');
const assert = require('node:assert/strict');
const { describe, test, ownEnv, runOk } = require('@omega.js/devkit/test');

const { installForPlainRun, MARKER } = require('@omega.js/devkit/test/connect-trap');
const { LANE_ENV } = require('@omega.js/devkit/test/declared-lanes');

const PRELOAD = require.resolve('@omega.js/devkit/test/connect-trap-preload');

/** Whether a child Node started with `-r` and the preload file finds the trap armed on its first line. */
const armedInChild = (env) => runOk(process.execPath, ['-r', PRELOAD, '-p', 'Boolean(globalThis.__omegaConnectTrap?.installed)'], { env }).trim();

describe('the connect trap is armed on a plain run, and stands down for extended and lane runs', () => {
  test('an extended run arms no trap', () => {
    installForPlainRun({ env: { TEST_EXTENDED_MODE: 'true' } });
    assert.strictEqual(globalThis[MARKER], undefined);
  });

  test('a lane run arms no trap', () => {
    installForPlainRun({ env: { [LANE_ENV]: 'stripe-live' } });
    assert.strictEqual(globalThis[MARKER], undefined);
  });

  test('the preload file arms the trap before a program\'s first line, and an extended run\'s leaves it off', () => {
    assert.strictEqual(armedInChild(ownEnv(['TEST_EXTENDED_MODE', LANE_ENV])), 'true');
    assert.strictEqual(armedInChild(ownEnv({ TEST_EXTENDED_MODE: 'true', [LANE_ENV]: undefined })), 'false');
  });

  test('a plain run arms the trap with loopback allowed', async (t) => {
    installForPlainRun({ env: {} });
    assert.strictEqual(globalThis[MARKER].installed, true);

    const server = net.createServer((socket) => socket.end());
    t.after(() => server.close());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    await new Promise((resolve, reject) => {
      const socket = net.connect(server.address().port, '127.0.0.1', () => { socket.end(); resolve(); });
      socket.on('error', reject);
    });

    assert.throws(() => new net.Socket().connect(443, 'firestore.googleapis.com'), { code: 'CONNECT_TRAP' }, 'a non-loopback connect is refused');
    assert.throws(() => dns.lookup('firestore.googleapis.com', () => {}), { code: 'CONNECT_TRAP' }, 'a non-loopback lookup is refused');
  });
});
