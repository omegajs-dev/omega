// Unit tests for src/ports.js: port auto-allocation.
//
// Real-execution only (no mocks): probes bind real sockets on 127.0.0.1,
// bump-if-taken runs against a real blocker server, and the ports file
// round-trips through a real temp dir. Test ports live in the uncommon
// 42xxx range so parallel suites/CI don't collide with real services.
// Another run that keeps its port is a real process.

const assert = require('node:assert/strict');
const {
  describe, test, mkTmp, freePort, applyEnv, start, SPAWN_TIMEOUT,
} = require('@omega.js/devkit/test');
const { randomInt } = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const {
  CLASSIC_PORTS,
  FAMILY_UNAVAILABLE,
  isPortFree,
  isTcpPortFree,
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

// This process publishes one port, so a read that misses the env it was handed shows.
applyEnv({ OMEGA_FIRESTORE_PORT: '5108' });

/** Bind a real blocker on a port; returns close(). host defaults to
 * 127.0.0.1; pass null for a wildcard listener, '::1' for v6-loopback. */
function block(port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(host === null ? { port } : { port, host }, () => {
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

// Another run: once told to, it picks a website's port as `omega dev` does, prints it, and lives on until it is ended.
const RUN = `
const { resolvePorts } = require(process.argv[1]);
process.stdin.once('data', async () => {
  const { ports } = await resolvePorts({ wanted: { website: Number(process.argv[2]) }, hold: true });
  console.log(ports.website);
});
console.log('loaded');
`;

/**
 * Start `count` other runs that each want the port `wanted`, and tell them all to pick once every one has loaded.
 * @param {object} t - The case's context; the runs end with it.
 * @param {number} wanted - The port each asks for.
 * @param {number} [count] - How many runs.
 * @returns {Promise<{run: object, port: number}[]>} Each run still living, and the port it picked.
 */
async function otherRuns(t, wanted, count = 1) {
  const runs = Array.from({ length: count }, () => start(process.execPath, ['-e', RUN, PORTS, String(wanted)], { stdin: 'open' }));
  t.after(() => Promise.all(runs.map((run) => run.end('SIGKILL'))));
  const allPrint = (line) => t.waitFor(() => runs.forEach((run) => assert.match(run.stdout(), line, run.output())), { timeout: SPAWN_TIMEOUT });

  await allPrint(/^loaded\n/);
  for (const run of runs) run.child.stdin.write('pick\n');
  await allPrint(/^loaded\n\d+\n/);
  return runs.map((run) => ({ run, port: Number(run.stdout().split('\n')[1]) }));
}

describe('ports', () => {
  // ---- isPortFree
  test('isPortFree: free port true, blocked port false', async () => {
    assert.strictEqual(await isPortFree(42801), true);
    const close = await block(42801);
    try {
      assert.strictEqual(await isPortFree(42801), false);
    } finally {
      await close();
    }
  });

  test('isPortFree sees listeners on EVERY bind surface (macOS coexistence)', async () => {
    // On macOS/BSD, wildcard and specific-address listeners coexist per port, so
    // a probe of 127.0.0.1 alone reads a port free while one brand's https proxy
    // holds it on IPv6 *, and the next brand's emulator crashes at the real bind.
    const wildcard = await block(42802, null);
    try {
      assert.strictEqual(await isPortFree(42802), false, 'wildcard listener must read busy');
    } finally {
      await wildcard();
    }

    const v4only = await block(42802, '127.0.0.1');
    try {
      assert.strictEqual(await isPortFree(42802), false, 'v4-specific listener must read busy');
    } finally {
      await v4only();
    }

    let v6only;
    try {
      v6only = await block(42802, '::1');
    } catch (error) {
      v6only = null; // host without IPv6 — the ::1 leg is vacuously covered
    }
    if (v6only) {
      try {
        assert.strictEqual(await isPortFree(42802), false, 'v6-loopback listener must read busy');
      } finally {
        await v6only();
      }
    }

    assert.strictEqual(await isPortFree(42802), true, 'all listeners closed → free again');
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

  test('isPortFree: a UDP socket on the IPv4 wildcard reads busy, and free once it closes', async () => {
    // firebase-tools on macOS counts a UDP socket as a taken port, so a TCP-only probe hands it one it refuses.
    const close = await holdUdp(42870, 'udp4');
    try {
      assert.strictEqual(await isPortFree(42870), false, 'udp4 wildcard socket must read busy');
    } finally {
      await close();
    }

    assert.strictEqual(await isPortFree(42870), true, 'socket closed → free again');
  });

  test('isPortFree: a UDP socket on the IPv6 wildcard reads busy', async (t) => {
    let close;
    try {
      close = await holdUdp(42872, 'udp6');
    } catch (error) {
      if (!FAMILY_UNAVAILABLE.includes(error.code)) throw error;
      return t.skip(`no IPv6 on this host (${error.code})`);
    }
    try {
      assert.strictEqual(await isPortFree(42872), false, 'udp6 wildcard socket must read busy');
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

  // ---- resolvePorts
  test('resolvePorts: all free → classic values untouched, nothing bumped', async () => {
    const { ports, bumped } = await resolvePorts({ wanted: { a: 42810, b: 42811 } });
    assert.deepStrictEqual(ports, { a: 42810, b: 42811 });
    assert.deepStrictEqual(bumped, []);
  });

  test('resolvePorts: taken port bumps +1 until free', async () => {
    const close = await block(42820);
    try {
      const { ports, bumped } = await resolvePorts({ wanted: { a: 42820 } });
      assert.strictEqual(ports.a, 42821);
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

  test('resolvePorts: claimed-set prevents two names landing on one port', async () => {
    // b wants a's port — must skip past it even though the OS says it is free.
    const { ports } = await resolvePorts({ wanted: { a: 42830, b: 42830 } });
    assert.strictEqual(ports.a, 42830);
    assert.strictEqual(ports.b, 42831);
  });

  test('resolvePorts: claimed-set shared across calls (multi-family boots)', async () => {
    const claimed = new Set();
    const first = await resolvePorts({ wanted: { a: 42840 }, claimed });
    const second = await resolvePorts({ wanted: { b: 42840 }, claimed });
    assert.strictEqual(first.ports.a, 42840);
    assert.strictEqual(second.ports.b, 42841);
  });

  test('resolvePorts: free pin honored verbatim, never bumped', async () => {
    const { ports, bumped } = await resolvePorts({
      wanted: { a: 42850 },
      pins: { a: 42855 },
    });
    assert.strictEqual(ports.a, 42855);
    assert.deepStrictEqual(bumped, []);
  });

  test('resolvePorts: busy pin throws naming the pin', async () => {
    const close = await block(42860);
    try {
      await assert.rejects((() => resolvePorts({ wanted: { a: 42800 }, pins: { a: 42860 } }))(), { message: /pinned via config ports\.a/ });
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

    const { ports, bumped } = await resolvePorts({ wanted: { a: 5001 }, hosting: ['a'] });
    assert.ok(ports.a > 5001, `${ports.a} should be past 5001`);
    assert.deepStrictEqual(bumped, ['a']);
    assert.ok(binds.callCount() > 0, 'a probe is seen when there is one');
  });

  test('resolvePorts: a website steps past the port another run keeps', async (t) => {
    // From below the ports a system hands out by itself, where any outbound socket may hold the next one.
    const [first] = await otherRuns(t, randomInt(20000, 32000));
    const [second] = await otherRuns(t, first.port);

    assert.strictEqual(second.port, first.port + 1);
  });

  test('resolvePorts: a pin on the port another run keeps is refused, naming the pin', async (t) => {
    const [{ port }] = await otherRuns(t, await freePort());

    await assert.rejects(resolvePorts({ wanted: { website: port }, pins: { website: port }, hold: true }), {
      message: new RegExp(`^Port ${port} \\(pinned via config ports\\.website\\) is already in use`),
    });
  });

  test('resolvePorts: four runs that ask for one port at the same moment each get their own', async (t) => {
    const picked = (await otherRuns(t, await freePort(), 4)).map(({ port }) => port);

    assert.strictEqual(new Set(picked).size, 4, `the runs picked ${picked.join(', ')}`);
  });

  test('resolvePorts: a run keeps its port until it is killed, and not after', async (t) => {
    const [{ run, port }] = await otherRuns(t, await freePort());
    assert.strictEqual(await isPortFree(port), false, 'the run lives');

    run.child.kill('SIGKILL');
    await run.done;

    assert.strictEqual(await isPortFree(port), true, 'the run is gone');
  });

  test('resolvePorts: the port a run keeps is still there for its own server', async () => {
    const { ports } = await resolvePorts({ wanted: { website: await freePort() }, hold: true });
    assert.strictEqual(await isPortFree(ports.website), false, 'another run reads it taken');
    assert.strictEqual(await isTcpPortFree(ports.website), true, 'the look before its own server reads it free');

    // Each rejects when its server cannot listen: on every address, then on 127.0.0.1 alone.
    for (const host of [null, '127.0.0.1']) {
      const close = await block(ports.website, host);
      await close();
    }
  });

  test('resolvePorts: a port picked for a child is left for that child to keep', async (t) => {
    const { ports } = await resolvePorts({ wanted: { website: await freePort() } });
    const [child] = await otherRuns(t, ports.website);

    assert.strictEqual(child.port, ports.website);
  });

  // ---- ports file
  test('ports file: write → read round-trips; clear removes', () => {
    const dir = mkTmp('ports-test-');
    writePortsFile(dir, { hosting: 5102 });
    assert.deepStrictEqual(readPortsFile(dir), { hosting: 5102 });
    clearPortsFile(dir);
    assert.strictEqual(readPortsFile(dir), null);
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
    assert.strictEqual(CLASSIC_PORTS.hub, 4400, 'the emulator hub: the backend sweep and test runner read it here');
  });
});
