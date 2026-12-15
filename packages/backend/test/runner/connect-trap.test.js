/**
 * Test: `emulator()` arms the connect trap on a plain run (loopback passes,
 * anything else throws), and `--extended` and `--lane=` stand it down. The arm
 * is `installForPlainRun({ env })`, read here with an env of each case's own; the
 * trap lasts this file's process, so the plain run's case comes last.
 */
const net = require('node:net');
const dns = require('node:dns');
const assert = require('node:assert/strict');
const { installForPlainRun, MARKER } = require('../../dist/test/connect-trap.js');
const { describe, test, LANE_ENV } = require('@omega.js/backend/test');

describe('The runner installs the connect trap on a plain run, and stands it down for extended and lane runs', () => {
  test('an-extended-run-stands-the-trap-down', () => {
    installForPlainRun({ env: { TEST_EXTENDED_MODE: 'true' } });
    assert.strictEqual(globalThis[MARKER], undefined, 'an extended run arms no trap');
  });

  test('a-lane-run-stands-the-trap-down', () => {
    installForPlainRun({ env: { [LANE_ENV]: 'stripe-live' } });
    assert.strictEqual(globalThis[MARKER], undefined, 'a lane run arms no trap');
  });

  test('a-plain-run-arms-the-trap-with-loopback-allowed', async (t) => {
    installForPlainRun({ env: {} });
    assert.strictEqual(globalThis[MARKER].installed, true, 'a plain run arms the trap');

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
