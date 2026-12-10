/**
 * The socket-free contract, asserted rather than assumed: on a plain `omega test`
 * a suite's `emulator()` arms the connect trap in its process, so nothing there can
 * reach the REAL Firebase project with whatever credentials the environment carries.
 * The framework rewrites this file on every verb, so a local edit is lost.
 */
const net = require('node:net');
const dns = require('node:dns');
const assert = require('node:assert/strict');
const { describe, test, before, emulator, LANE_ENV } = require('@omega.js/backend/test');

// `--extended` and `--lane=` runs exist to reach real services, so the runner arms no trap there
const STANDS_DOWN = process.env.TEST_EXTENDED_MODE || process.env[LANE_ENV]
  ? 'the connect trap stands down under --extended and --lane='
  : false;

describe('Socket-free: the connect trap is armed and refuses', () => {
  before(() => emulator());

  test('the-connect-trap-is-armed', { skip: STANDS_DOWN || false }, () => {
    assert.ok(globalThis.__omegaConnectTrap?.installed, 'the connect trap is not armed: a plain run can reach the network');
  });

  test('a-tcp-connect-past-loopback-is-refused', { skip: STANDS_DOWN || false }, () => {
    assert.throws(() => new net.Socket().connect(443, 'firestore.googleapis.com'), (e) => e.code === 'CONNECT_TRAP', 'a TCP connect went through: the live Firestore is one call away');
  });

  test('resolving-a-hostname-past-loopback-is-refused', { skip: STANDS_DOWN || false }, () => {
    assert.throws(() => dns.lookup('firestore.googleapis.com', () => {}), (e) => e.code === 'CONNECT_TRAP', 'a DNS lookup went through');
  });
});
