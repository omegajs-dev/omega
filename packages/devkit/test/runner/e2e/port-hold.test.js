// Unit tests for src/test/port-hold.js — the e2e lanes' classic-port hold.
//
// Real sockets, on a private high range: the module's whole promise is what a
// real bind does or does not see, and it never runs against the classic ports
// here (holding :4000 in a unit test would take a developer's dev server).

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const net = require('node:net');
const { CLASSIC_PORTS, isPortFree } = require('@omega.js/config');

const { holdClassicPorts, releasePorts, holdAddress, CLASSIC_HOLD_PORTS } = require('../../../src/test/port-hold.js');

/** Can this address still be bound? (the allocator's question, one address of it) */
function bindable(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host }, () => server.close(() => resolve(true)));
  });
}

function listen(port, host) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.end('alive'));
    server.once('error', reject);
    server.listen({ port, host }, () => resolve(server));
  });
}

function connect(port, host) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ port, host }, () => { socket.end(); resolve(true); });
    socket.once('error', reject);
  });
}

describe('port-hold', () => {
  test('CLASSIC_HOLD_PORTS is every classic port plus the two HTTPS proxy ports, deduped', () => {
    for (const port of Object.values(CLASSIC_PORTS)) {
      assert.ok(CLASSIC_HOLD_PORTS.includes(port), `the allocator starts from ${port} — it must be held`);
    }
    assert.ok(CLASSIC_HOLD_PORTS.includes(4443), "web's internal HTTPS port");
    assert.ok(CLASSIC_HOLD_PORTS.includes(5443), "the backend's internal HTTPS port");
    assert.strictEqual(CLASSIC_HOLD_PORTS.length, new Set(CLASSIC_HOLD_PORTS).size, 'no port is held twice');
  });

  test('a held port reads as taken to the allocator, and releasing gives it back', async () => {
    const ports = [46041, 46042];
    const hold = await holdClassicPorts(ports);

    try {
      assert.deepStrictEqual(hold.held, ports);
      assert.deepStrictEqual(hold.busy, []);
      const addresses = hold.servers.map((server) => `${server.address().address}:${server.address().port}`);
      assert.strictEqual(new Set(addresses).size, addresses.length, 'one listener per bound address');
      for (const server of hold.servers) {
        const { address } = server.address();
        assert.ok(['127.0.0.1', '::1'].includes(address), `${address} must be a loopback bind, never the wildcard`);
      }
      for (const port of ports) {
        assert.strictEqual(await isPortFree(port), false, `:${port} must read as taken to the allocator while held`);
      }
    } finally {
      releasePorts(hold.servers);
    }

    for (const port of ports) {
      assert.strictEqual(await bindable(port, '127.0.0.1'), true, `:${port} must be free again after release`);
    }
  });

  test("somebody else's live listener is reported busy and left completely alone", async () => {
    const port = 46043;
    const incumbent = await listen(port, '127.0.0.1');

    try {
      const hold = await holdClassicPorts([port]);
      assert.deepStrictEqual(hold.busy, [port]);
      assert.deepStrictEqual(hold.held, []);
      // The partial binds are closed, not kept: SO_REUSEADDR would let a
      // more-specific socket win and steal their localhost traffic for the run.
      assert.deepStrictEqual(hold.servers, []);
      assert.strictEqual(await connect(port, '127.0.0.1'), true, 'their listener still answers');
      releasePorts(hold.servers);
    } finally {
      incumbent.close();
    }
  });

  test("a foreign wildcard listener is busy to the default hold, and nothing is bound beside it", async () => {
    const port = 46059;
    const incumbent = await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen({ port }, () => resolve(server));
    });
    let hold = { servers: [] };

    try {
      hold = await holdClassicPorts([port]);
      assert.deepStrictEqual(hold.busy, [port]);
      assert.deepStrictEqual(hold.servers, []);
    } finally {
      releasePorts(hold.servers);
      incumbent.close();
    }
  });

  test('a client holding a connection open never keeps a released port from closing', async () => {
    const port = 46045;
    const hold = await holdClassicPorts([port]);
    const accepted = Promise.race(hold.servers.map((server) => new Promise((resolve) => server.once('connection', resolve))));
    const client = net.connect({ port, host: '127.0.0.1' });
    client.on('error', () => {});

    try {
      await accepted;
      const closed = hold.servers.map((server) => new Promise((resolve) => server.once('close', () => resolve(true))));
      releasePorts(hold.servers);
      const ceiling = new Promise((resolve) => setTimeout(() => resolve(false), 2000).unref());
      for (const close of closed) {
        assert.strictEqual(await Promise.race([close, ceiling]), true, `a held listener on :${port} must close within 2 s of release`);
      }
    } finally {
      client.destroy();
    }
  });

  test('releasePorts is safe on an empty list and on already-closed listeners', async () => {
    const hold = await holdClassicPorts([46044]);
    releasePorts(hold.servers);
    releasePorts(hold.servers);
    releasePorts(undefined);
    assert.strictEqual(await bindable(46044, '127.0.0.1'), true);
  });

  // ---- an address family this host does not have is NOT a busy port
  test('a ::1 bind refused for want of IPv6 is not applicable, never busy', async () => {
    const seen = [];
    // The three codes a host with IPv6 off answers with. A hold that read them
    // as "busy" would report every classic port taken and bump the whole stack
    // for nothing.
    for (const code of ['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EINVAL']) {
      const bind = async (port, host) => {
        seen.push(host);
        if (host === '::1') return { status: 'unavailable' };
        return { status: 'held', server: { close: () => {} } };
      };

      const hold = await holdClassicPorts([46051], { bind, probe: async () => true });
      assert.deepStrictEqual(hold.held, [46051], `${code} must not make the port busy`);
      assert.deepStrictEqual(hold.busy, []);
      assert.strictEqual(hold.servers.length, 1, 'the address that DOES exist is held');
    }
    assert.deepStrictEqual(seen.slice(0, 2), ['127.0.0.1', '::1'], 'every address is still attempted');
  });

  test('the hold binds the two loopback addresses only, never the bare wildcard', async () => {
    const seen = [];
    const bind = async (port, host) => {
      seen.push(host);
      return { status: 'held', server: { close: () => {} } };
    };

    const hold = await holdClassicPorts([46054, 46055], { bind, probe: async () => true });

    // On Linux a wildcard listener collides with the holder's own loopback bind.
    assert.strictEqual(seen.includes(null), false, 'no bind carries a null (wildcard) host');
    assert.deepStrictEqual(seen, ['127.0.0.1', '::1', '127.0.0.1', '::1']);
    assert.deepStrictEqual(hold.held, [46054, 46055]);
    assert.strictEqual(hold.servers.length, 4, 'one listener per bound address');
  });

  test('a port the probe reads as taken is busy, and no bind is attempted on it', async () => {
    const bound = [];
    const bind = async (port, host) => {
      bound.push(port);
      return { status: 'held', server: { close: () => {} } };
    };
    const probe = async (port) => port !== 46057;

    const hold = await holdClassicPorts([46056, 46057], { bind, probe });

    assert.deepStrictEqual(hold.busy, [46057]);
    assert.deepStrictEqual(hold.held, [46056]);
    assert.strictEqual(bound.includes(46057), false, 'a port the probe calls taken is never bound');
  });

  test('holdAddress classifies the real bind error: EADDRINUSE busy, missing family not applicable', async () => {
    // Real socket, real error: something else owns it, so the bind fails EADDRINUSE.
    const port = 46052;
    const incumbent = await listen(port, '127.0.0.1');
    try {
      assert.deepStrictEqual(await holdAddress(port, '127.0.0.1'), { status: 'busy' });
    } finally {
      incumbent.close();
    }

    // The address family branch, driven by an address this host cannot bind.
    const unavailable = await holdAddress(port, '203.0.113.7');
    assert.strictEqual(unavailable.status, 'unavailable', 'EADDRNOTAVAIL is a family this host lacks, not an occupant');
  });

  test('one busy address makes the whole port busy, and the partial binds are closed', async () => {
    const closed = [];
    const bind = async (port, host) => (host === '::1'
      ? { status: 'busy' }
      : { status: 'held', server: { close: () => closed.push(host) } });

    const hold = await holdClassicPorts([46053], { bind, probe: async () => true });

    assert.deepStrictEqual(hold.busy, [46053]);
    assert.deepStrictEqual(hold.held, []);
    assert.deepStrictEqual(hold.servers, []);
    assert.deepStrictEqual(closed, ['127.0.0.1'], 'SO_REUSEADDR means a kept partial bind would steal their traffic');
  });
});
