// Unit tests for src/ports.js: port auto-allocation.
//
// Real-execution only (no mocks): probes bind real sockets on 127.0.0.1,
// bump-if-taken runs against a real blocker server, and the ports file
// round-trips through a real temp dir. Another run is a real process. Each
// case starts from free ports of its own, so two runs of this file at once
// both pass.

const assert = require('node:assert/strict');
const {
  describe, test, mkTmp, freePort, freePorts, applyEnv, ownEnv, run, start, SPAWN_TIMEOUT,
} = require('@omega.js/devkit/test');
const dgram = require('node:dgram');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const {
  CLASSIC_PORTS,
  FAMILY_UNAVAILABLE,
  isPortFree,
  isPortQuiet,
  signOf,
  resolvePorts,
  writePortsFile,
  readPortsFile,
  clearPortsFile,
  readSiblingPorts,
  envName,
  portsToEnv,
  envPort,
  envPorts,
} = require('../../src/ports.js');

// This process publishes one port, so a read that misses the env it was handed shows. It is no run of tests itself,
// so the ports file it reads and writes is the one of `npm start`.
applyEnv({ OMEGA_FIRESTORE_PORT: '5108', OMEGA_TEST_PORTS: undefined });

/** Bind a real blocker on a port; returns close(). host defaults to 127.0.0.1; pass
 * null for a wildcard listener, '::1' for v6-loopback, '::' for the IPv6 wildcard alone. */
function block(port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(host === null ? { port } : { port, host, ipv6Only: host === '::' }, () => {
      resolve(() => new Promise((done) => server.close(done)));
    });
  });
}

/** Hold a real UDP socket on a port's wildcard (type 'udp4', or 'udp6' held IPv6-only); returns close(). */
function holdUdp(port, type) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(type === 'udp6' ? { type, ipv6Only: true } : type);
    socket.once('error', reject);
    socket.bind({ port }, () => {
      resolve(() => new Promise((done) => socket.close(done)));
    });
  });
}

const PORTS = require.resolve('../../src/ports.js');

// Another run: once told to, it picks the ports it was asked for, prints them, and lives on, none of them opened, until it is ended.
const RUN = `
const { resolvePorts } = require(process.argv[1]);
process.stdin.once('data', async () => {
  const { ports } = await resolvePorts(JSON.parse(process.argv[2]));
  console.log(JSON.stringify(ports));
});
console.log('loaded');
`;

/**
 * Start `count` other runs that each ask for the same ports, and tell them all to pick once every one has loaded.
 * @param {object} t - The case's context; the runs end with it.
 * @param {object} asked - What each hands resolvePorts.
 * @param {{count?: number, env?: object}} [options] - How many runs, and the environment each runs in.
 * @returns {Promise<{other: object, ports: object}[]>} Each run still living, and the ports it picked.
 */
async function otherRuns(t, asked, { count = 1, env = ownEnv() } = {}) {
  const others = Array.from({ length: count }, () => start(process.execPath, ['-e', RUN, PORTS, JSON.stringify(asked)], { env, stdin: 'open' }));
  t.after(() => Promise.all(others.map((other) => other.end('SIGKILL'))));
  const allPrint = (line) => t.waitFor(() => others.forEach((other) => assert.match(other.stdout(), line, other.output())), { timeout: SPAWN_TIMEOUT });

  await allPrint(/^loaded\n/);
  for (const other of others) other.child.stdin.write('pick\n');
  await allPrint(/^loaded\n.+\n/);
  return others.map((other) => ({ other, ports: JSON.parse(other.stdout().split('\n')[1]) }));
}

// Another run of the same target: it publishes a map, says so, and lives on until it is ended.
const PUBLISHING_RUN = `
require(process.argv[1]).writePortsFile(process.argv[2], { hosting: 5102 });
console.log('published');
setInterval(() => {}, 60000);
`;

// A run that publishes a map, prints what it then reads, and retracts it as it stops.
const PASSING_RUN = `
const { writePortsFile, readPortsFile, clearPortsFile } = require(process.argv[1]);
writePortsFile(process.argv[2], { hosting: 25002 });
console.log(JSON.stringify(readPortsFile(process.argv[2])));
clearPortsFile(process.argv[2]);
`;

// A server that never takes a connection: its process stands still once it listens, so one more than its queue holds hears nothing.
const STANDING_SERVER = `
require('node:net').createServer().listen({ port: Number(process.argv[1]), host: '127.0.0.1', backlog: 1 }, () => {
  require('node:fs').writeSync(1, 'listening\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});
`;

const EMULATORS = ['auth', 'functions', 'firestore', 'database', 'hosting', 'storage', 'pubsub', 'ui'];

describe('ports', () => {
  // ---- isPortFree
  test('isPortFree: free port true, blocked port false', async (t) => {
    const { port } = await freePorts(['port']);
    assert.strictEqual(await isPortFree(port), true);
    const close = await block(port);
    try {
      assert.strictEqual(await isPortFree(port), false);
    } finally {
      await close();
    }
  });

  test('isPortFree sees listeners on EVERY bind surface (macOS coexistence)', async (t) => {
    // On macOS/BSD, wildcard and specific-address listeners coexist per port, so
    // a probe of 127.0.0.1 alone reads a port free while one brand's https proxy
    // holds it on IPv6 *, and the next brand's emulator crashes at the real bind.
    const { port } = await freePorts(['port']);
    const wildcard = await block(port, null);
    try {
      assert.strictEqual(await isPortFree(port), false, 'wildcard listener must read busy');
    } finally {
      await wildcard();
    }

    const v4only = await block(port, '127.0.0.1');
    try {
      assert.strictEqual(await isPortFree(port), false, 'v4-specific listener must read busy');
    } finally {
      await v4only();
    }

    let v6only;
    try {
      v6only = await block(port, '::1');
    } catch (error) {
      v6only = null; // host without IPv6: the ::1 leg is vacuously covered
    }
    if (v6only) {
      try {
        assert.strictEqual(await isPortFree(port), false, 'v6-loopback listener must read busy');
      } finally {
        await v6only();
      }
    }

    assert.strictEqual(await isPortFree(port), true, 'all listeners closed → free again');
  });

  test('isPortFree: an IPv4-wildcard (0.0.0.0) holder reads busy', async () => {
    // The shape Docker port forwards and most non-loopback dev servers bind.
    // On macOS/BSD an IPv6-wildcard bind COEXISTS with it, so the ::/::1/
    // 127.0.0.1 probes all succeed and the port false-reads free — the
    // allocator then hands firebase a port it cannot take.
    const port = await freePort();
    const close = await block(port, '0.0.0.0');
    try {
      assert.strictEqual(await isPortFree(port), false, 'v4-wildcard listener must read busy');
    } finally {
      await close();
    }

    assert.strictEqual(await isPortFree(port), true, 'listener closed → free again');
  });

  test('isPortFree: a UDP socket on the IPv4 wildcard reads busy, and free once it closes', async (t) => {
    // firebase-tools on macOS counts a UDP socket as a taken port, so a TCP-only probe hands it one it refuses.
    const { port } = await freePorts(['port']);
    const close = await holdUdp(port, 'udp4');
    try {
      assert.strictEqual(await isPortFree(port), false, 'udp4 wildcard socket must read busy');
    } finally {
      await close();
    }

    assert.strictEqual(await isPortFree(port), true, 'socket closed → free again');
  });

  test('isPortFree: a UDP socket on the IPv6 wildcard reads busy', async (t) => {
    const { port } = await freePorts(['port']);
    let close;
    try {
      close = await holdUdp(port, 'udp6');
    } catch (error) {
      if (!FAMILY_UNAVAILABLE.includes(error.code)) throw error;
      return t.skip(`no IPv6 on this host (${error.code})`);
    }
    try {
      assert.strictEqual(await isPortFree(port), false, 'udp6 wildcard socket must read busy');
    } finally {
      await close();
    }
  });

  test('isPortFree: a look at a port with a UDP socket on it never takes it over TCP', async (t) => {
    // The run behind that socket may be starting its server at this very moment, and a look that binds would take its port.
    const port = await freePort();
    t.after(await holdUdp(port, 'udp4'));
    const { mock: binds } = t.mock.method(net.Server.prototype, 'listen');

    assert.strictEqual(await isPortFree(port), false);
    assert.strictEqual(binds.callCount(), 0);
  });

  // ---- isPortQuiet
  for (const host of ['127.0.0.1', '::1', '0.0.0.0', '::']) {
    test(`isPortQuiet: a server on ${host} is heard, and its port is quiet once it closes`, async (t) => {
      const { port } = await freePorts(['port']);
      let close;
      try {
        close = await block(port, host);
      } catch (error) {
        if (!FAMILY_UNAVAILABLE.includes(error.code)) throw error;
        return t.skip(`no IPv6 on this host (${error.code})`);
      }
      t.after(close);
      assert.strictEqual(await isPortQuiet(port), false);

      await close();
      assert.strictEqual(await isPortQuiet(port), true);
    });
  }

  // The system itself gives up on such a server after more than a minute, so the case's limit is under that.
  test('isPortQuiet: a server that never answers is heard as one, and the ask ends', { timeout: SPAWN_TIMEOUT, skip: process.platform === 'win32' && 'a full queue refuses on Windows' }, async (t) => {
    const { port } = await freePorts(['port']);
    const server = start(process.execPath, ['-e', STANDING_SERVER, String(port)]);
    t.after(() => server.end('SIGKILL'));
    await t.waitFor(() => assert.match(server.stdout(), /^listening\n/, server.output()), { timeout: SPAWN_TIMEOUT });
    // More than its queue holds, all on their way before the first is let in.
    const waiting = Array.from({ length: 4 }, () => net.connect({ port, host: '127.0.0.1' }).on('error', () => {}));
    t.after(() => waiting.forEach((socket) => socket.destroy()));
    await once(waiting[0], 'connect');

    assert.strictEqual(await isPortQuiet(port), false);
  });

  // ---- resolvePorts
  test('resolvePorts: all free → wanted values untouched, nothing bumped', async (t) => {
    const wanted = await freePorts(['a', 'b']);
    const { ports, bumped } = await resolvePorts({ wanted });
    assert.deepStrictEqual(ports, wanted);
    assert.deepStrictEqual(bumped, []);
  });

  test('resolvePorts: taken port bumps +1 until free', async (t) => {
    const { port, next } = await freePorts(['port', 'next']);
    const close = await block(port);
    try {
      const { ports, bumped } = await resolvePorts({ wanted: { a: port } });
      assert.strictEqual(ports.a, next);
      assert.deepStrictEqual(bumped, ['a']);
    } finally {
      await close();
    }
  });

  test('resolvePorts: a wanted port held on 0.0.0.0 bumps, never resolves in place', async () => {
    const port = await freePort();
    const close = await block(port, '0.0.0.0');
    try {
      const { ports, bumped } = await resolvePorts({ wanted: { a: port } });
      // freePort draws from the ephemeral range, where any outbound socket may hold port + 1.
      assert.ok(ports.a > port, `${ports.a} should be past the held ${port}`);
      assert.deepStrictEqual(bumped, ['a']);
    } finally {
      await close();
    }
  });

  test('resolvePorts: claimed-set prevents two names landing on one port', async (t) => {
    // b wants a's port: must skip past it even though the OS says it is free.
    const { port, next } = await freePorts(['port', 'next']);
    const { ports } = await resolvePorts({ wanted: { a: port, b: port } });
    assert.strictEqual(ports.a, port);
    assert.strictEqual(ports.b, next);
  });

  test('resolvePorts: claimed-set shared across calls (multi-family boots)', async (t) => {
    const { port, next } = await freePorts(['port', 'next']);
    const claimed = new Set();
    const first = await resolvePorts({ wanted: { a: port }, claimed });
    const second = await resolvePorts({ wanted: { b: port }, claimed });
    assert.strictEqual(first.ports.a, port);
    assert.strictEqual(second.ports.b, next);
  });

  test('resolvePorts: free pin honored verbatim, never bumped', async (t) => {
    const { port, next } = await freePorts(['port', 'next']);
    const { ports, bumped } = await resolvePorts({
      wanted: { a: port },
      pins: { a: next },
    });
    assert.strictEqual(ports.a, next);
    assert.deepStrictEqual(bumped, []);
  });

  test('resolvePorts: busy pin throws naming the pin', async (t) => {
    const { port, next } = await freePorts(['port', 'next']);
    const close = await block(next);
    try {
      await assert.rejects(resolvePorts({ wanted: { a: port }, pins: { a: next } }), { message: /pinned via config ports\.a/ });
    } finally {
      await close();
    }
  });

  test('resolvePorts: a name firebase serves hosting on passes over 5001, and a pin on it is refused before any probe', async (t) => {
    // A look at the real probe's TCP binds.
    const { mock: binds } = t.mock.method(net.Server.prototype, 'listen');

    await assert.rejects(resolvePorts({ wanted: { a: 42880 }, pins: { a: 5001 }, hosting: ['a'] }), {
      message: 'Port 5001 (pinned via config ports.a) is one firebase never serves hosting on: pick another',
    });
    assert.strictEqual(binds.callCount(), 0, 'the refusal probed no port');

    // The usual ports past it count as claimed, so the case takes none of them.
    const claimed = new Set(Array.from({ length: 98 }, (_, at) => 5002 + at));
    const { ports, bumped } = await resolvePorts({ wanted: { a: 5001 }, hosting: ['a'], claimed, env: {} });
    assert.ok(ports.a > 5001, `${ports.a} should be past 5001`);
    assert.deepStrictEqual(bumped, ['a']);
    assert.ok(binds.callCount() > 0, 'a probe is seen when there is one');
  });

  // ---- resolvePorts beside another run
  test('signOf: 10,000 above a port, and 5,000 below one too high for that, so the live reload of a test and of a dev run never share one', () => {
    assert.deepStrictEqual([9099, 35729, 55535, 55536, 55729].map(signOf), [19099, 45729, 65535, 50536, 50729]);
  });

  test('resolvePorts: a run that asks for the ports another run picked and has not opened gets none of them', async (t) => {
    const wanted = await freePorts(EMULATORS);
    const [first] = await otherRuns(t, { wanted });
    const [second] = await otherRuns(t, { wanted });

    assert.deepStrictEqual(first.ports, wanted, 'the first run had them all to itself');
    const taken = Object.values(first.ports);
    assert.deepStrictEqual(Object.entries(second.ports).filter(([, port]) => taken.includes(port)), []);
  });

  test('resolvePorts: four runs that ask for the same ports at the same moment share none', async (t) => {
    const wanted = await freePorts(EMULATORS);
    const picked = (await otherRuns(t, { wanted }, { count: 4 })).flatMap(({ ports }) => Object.values(ports));

    assert.strictEqual(new Set(picked).size, 4 * EMULATORS.length, `the runs picked ${picked.join(', ')}`);
  });

  test('resolvePorts: a picked port shows nothing to lsof, reads free to its own run, and its server opens it on every address', { skip: process.platform === 'win32' && 'no lsof on Windows' }, async (t) => {
    const { port } = await freePorts(['port']);
    const { ports } = await resolvePorts({ wanted: { website: port } });
    assert.strictEqual(ports.website, port);

    // Every socket on the number, so nothing listed is nothing for firebase-tools' macOS check, which adds `-sTCP:LISTEN`.
    // That filter is left out: it keeps a UDP socket in the list on macOS and drops it on Linux.
    // The two flags in front keep lsof off a stalled network mount.
    const listed = (number) => run('lsof', ['-b', '-w', '-nP', '-i', `:${number}`]).stdout;
    assert.match(listed(signOf(port)), new RegExp(`\\b${process.pid}\\b`), 'the sign of this run is up, and lsof lists it at its own number');
    assert.strictEqual(listed(port), '');
    assert.strictEqual(await isPortFree(port), true);

    // Each rejects when its server cannot listen there.
    for (const host of [null, '0.0.0.0', '127.0.0.1']) {
      const close = await block(port, host);
      await close();
    }
  });

  test('resolvePorts: a port is its run\'s until that run is killed, and anybody\'s after', async (t) => {
    const { port } = await freePorts(['port']);
    const wanted = { auth: port };
    const [{ other }] = await otherRuns(t, { wanted });
    assert.notStrictEqual((await resolvePorts({ wanted })).ports.auth, port, 'the run lives');

    other.child.kill('SIGKILL');
    await other.done;

    assert.strictEqual((await resolvePorts({ wanted })).ports.auth, port, 'the run is gone');
  });

  test('resolvePorts: a run that asks for its own ports once more gets the same ones', async (t) => {
    const wanted = await freePorts(EMULATORS);
    const first = await resolvePorts({ wanted });
    const second = await resolvePorts({ wanted });

    assert.deepStrictEqual([first.ports, second.ports], [wanted, wanted]);
  });

  test('resolvePorts: a child gets the port its parent keeps for it, and a stranger the next one', async (t) => {
    const { port, next } = await freePorts(['port', 'next']);
    const wanted = { website: port };
    // This process is the parent.
    await resolvePorts({ wanted });
    const [child] = await otherRuns(t, { wanted, given: [port] });
    const [stranger] = await otherRuns(t, { wanted });

    assert.deepStrictEqual([child.ports.website, stranger.ports.website], [port, next]);
  });

  test('resolvePorts: two calls at once in one run for the same port leave each answer that run\'s own', async (t) => {
    const { port } = await freePorts(['port', 'next']);
    const calls = await Promise.all(['first', 'second'].map((name) => resolvePorts({ wanted: { [name]: port } })));
    const [first, second] = calls.flatMap(({ ports }) => Object.values(ports));
    const [stranger] = await otherRuns(t, { wanted: { first, second } });

    assert.deepStrictEqual(Object.values(stranger.ports).filter((picked) => picked === first || picked === second), []);
  });

  test('resolvePorts: a child moves off the port its parent named when a program is on it', async (t) => {
    const { port, next } = await freePorts(['port', 'next']);
    t.after(await block(port));
    const { ports } = await resolvePorts({ wanted: { website: port }, given: [port] });

    assert.strictEqual(ports.website, next);
  });

  test('resolvePorts: a pin on a port another run has is refused, naming the pin', async (t) => {
    const { port } = await freePorts(['port']);
    const wanted = { auth: port };
    await otherRuns(t, { wanted });

    await assert.rejects(resolvePorts({ wanted, pins: { auth: port } }), {
      message: new RegExp(`^Port ${port} \\(pinned via config ports\\.auth\\) is already in use`),
    });
  });

  test('resolvePorts: OMEGA_TEST_PORTS starts each usual port 20,000 higher, and moves no pin and no other number', async (t) => {
    const env = { OMEGA_TEST_PORTS: 'true' };
    const { ports } = await resolvePorts({ wanted: { auth: 9099, inner: 4443, other: 9123 }, env });
    const [{ ports: ofItsOwnEnv }] = await otherRuns(t, { wanted: { website: 4000 } }, { env: ownEnv(env) });

    // Another run of tests may have the first ones, so each is read as the start itself or one just past it.
    const starts = { auth: 29099, inner: 24443, other: 9123, website: 24000 };
    const picked = { ...ports, ...ofItsOwnEnv };
    assert.deepStrictEqual(Object.keys(starts).filter((name) => !(picked[name] >= starts[name] && picked[name] < starts[name] + 50)), [], JSON.stringify(picked));

    // Claimed ahead, so the pin is refused with no look at it: the case takes nobody's 9099, and the refusal says the pin stayed there.
    await assert.rejects(resolvePorts({ wanted: { auth: 9099 }, pins: { auth: 9099 }, claimed: new Set([9099]), env }), {
      message: /^Port 9099 \(pinned via config ports\.auth\) is already in use/,
    });
  });

  // ---- ports file
  test('ports file: write → read round-trips; clear removes', () => {
    const dir = mkTmp('ports-test-');
    writePortsFile(dir, { hosting: 5102 });
    assert.deepStrictEqual(readPortsFile(dir), { hosting: 5102 });
    clearPortsFile(dir);
    assert.strictEqual(readPortsFile(dir), null);
  });

  test('ports file: a run that did not write it leaves it', async (t) => {
    const dir = mkTmp('ports-test-');
    const other = start(process.execPath, ['-e', PUBLISHING_RUN, PORTS, dir]);
    t.after(() => other.end('SIGKILL'));
    await t.waitFor(() => assert.match(other.stdout(), /^published\n/, other.output()), { timeout: SPAWN_TIMEOUT });

    clearPortsFile(dir);

    assert.deepStrictEqual(readPortsFile(dir), { hosting: 5102 });
  });

  test('ports file: a run on the ports of tests has one of its own, and the one of npm start stays as it was', () => {
    const dir = mkTmp('ports-test-');
    writePortsFile(dir, { hosting: 5002 });
    const { stdout, output } = run(process.execPath, ['-e', PASSING_RUN, PORTS, dir], { env: ownEnv({ OMEGA_TEST_PORTS: 'true' }) });

    assert.strictEqual(stdout, '{"hosting":25002}\n', output);
    assert.deepStrictEqual(readPortsFile(dir), { hosting: 5002 });
  });

  test('ports file: dead-pid file is stale → null (crash leftover ignored)', () => {
    const dir = mkTmp('ports-test-');
    const file = path.join(dir, '.temp', 'ports.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // PID 1 is init/launchd — alive but not signalable by a user process on
    // macOS/Linux CI? Use an implausible high pid instead: kill(pid, 0) throws
    // ESRCH for non-existent pids, which is the staleness signal.
    fs.writeFileSync(file, JSON.stringify({ ports: { hosting: 5102 }, pid: 999999999 }));
    assert.strictEqual(readPortsFile(dir), null);
  });

  // No process outlives a start of the computer, so the pid in such a file is a stranger's: here this process's own
  test('ports file: one from before the last start of the computer is stale, though its pid runs', () => {
    const dir = mkTmp('ports-test-');
    const file = writePortsFile(dir, { hosting: 5102 });
    const startedAt = new Date(Date.now() - (os.uptime() + 3600) * 1000).toISOString();
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), startedAt }));

    assert.strictEqual(readPortsFile(dir), null);
  });

  test('ports file: absent and malformed both read as null', () => {
    const dir = mkTmp('ports-test-');
    assert.strictEqual(readPortsFile(dir), null);
    const file = path.join(dir, '.temp', 'ports.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not json');
    assert.strictEqual(readPortsFile(dir), null);
  });

  // ---- sibling ports (the map a target hands its browser code)
  test('readSiblingPorts: merges live sibling maps, skips own target dir and dead pids, empty without brand root', () => {
    // Brand layout: <root>/config/omega.json5 + targets/{backend,website}
    const brand = mkTmp('ports-test-brand-');
    fs.mkdirSync(path.join(brand, 'config'), { recursive: true });
    fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), '{}');
    const backend = path.join(brand, 'targets', 'backend');
    const website = path.join(brand, 'targets', 'website');
    fs.mkdirSync(path.join(backend, '.temp'), { recursive: true });
    fs.mkdirSync(path.join(website, '.temp'), { recursive: true });

    // Live backend map (our own pid = definitely alive)
    fs.writeFileSync(path.join(backend, '.temp', 'ports.json'), JSON.stringify({
      ports: { hosting: 5003, auth: 9099 }, pid: process.pid, startedAt: 'x',
    }));
    // Own target's file must be skipped even with a live pid (a previous run of THIS server)
    fs.writeFileSync(path.join(website, '.temp', 'ports.json'), JSON.stringify({
      ports: { website: 4999 }, pid: process.pid, startedAt: 'x',
    }));

    assert.deepStrictEqual(readSiblingPorts(website), { hosting: 5003, auth: 9099 });

    // A restarted emulator republishes new numbers — the NEXT read carries them
    // (the whole reason this is a use-time read)
    fs.writeFileSync(path.join(backend, '.temp', 'ports.json'), JSON.stringify({
      ports: { hosting: 5004, auth: 9100 }, pid: process.pid, startedAt: 'x',
    }));
    assert.deepStrictEqual(readSiblingPorts(website), { hosting: 5004, auth: 9100 });

    // Dead-pid sibling map is a crash leftover — ignored
    fs.writeFileSync(path.join(backend, '.temp', 'ports.json'), JSON.stringify({
      ports: { hosting: 5003 }, pid: 999999999, startedAt: 'x',
    }));
    assert.deepStrictEqual(readSiblingPorts(website), {});

    // Standalone consumer (no brand root) → empty map, caller falls back to classics
    assert.deepStrictEqual(readSiblingPorts(mkTmp('ports-test-')), {});
  });

  // ---- env mapping
  test('envName / portsToEnv / envPort round-trip', () => {
    assert.strictEqual(envName('hosting'), 'OMEGA_HOSTING_PORT');
    const env = portsToEnv({ hosting: 5102, auth: 9100 });
    assert.deepStrictEqual(env, { OMEGA_HOSTING_PORT: '5102', OMEGA_AUTH_PORT: '9100' });
    assert.strictEqual(envPort('hosting', { env }), 5102);
    assert.strictEqual(envPort('auth', { env }), 9100);
    assert.strictEqual(envPort('firestore', { env }), null);
    assert.strictEqual(envPort('hosting', { env: { OMEGA_HOSTING_PORT: 'garbage' } }), null);
  });

  test('with no env, envPort and envPorts read the process', () => {
    assert.strictEqual(envPort('firestore'), 5108);
    assert.strictEqual(envPorts().firestore, 5108);
  });

  test('envPorts: the whole injected map back out, garbage and foreign vars dropped', () => {
    assert.deepStrictEqual(envPorts({ env: portsToEnv({ hosting: 5102, auth: 9100 }) }), { hosting: 5102, auth: 9100 });
    assert.deepStrictEqual(envPorts({
      env: {
        OMEGA_AUTH_PORT: '9100',
        OMEGA_HOSTING_PORT: 'garbage',
        OMEGA_ENVIRONMENT: 'testing',
        PORT: '3000',
      },
    }), { auth: 9100 });
    assert.deepStrictEqual(envPorts({ env: {} }), {});
  });

  // ---- classic defaults sanity
  test('CLASSIC_PORTS carries the historical defaults', () => {
    assert.strictEqual(CLASSIC_PORTS.functions, 5001);
    assert.strictEqual(CLASSIC_PORTS.hosting, 5002);
    assert.strictEqual(CLASSIC_PORTS.firestore, 8080);
    assert.strictEqual(CLASSIC_PORTS.auth, 9099);
    assert.strictEqual(CLASSIC_PORTS.website, 4000);
    assert.strictEqual(CLASSIC_PORTS.livereload, 35729);
    assert.strictEqual(CLASSIC_PORTS.cdp, 9222);
    assert.strictEqual(CLASSIC_PORTS.hub, 4400, 'the emulator hub: the backend\'s test runner reads it here');
  });
});
