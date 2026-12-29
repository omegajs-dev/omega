/**
 * Port auto-allocation: classic defaults, probe at boot, bump +1 if taken. A pin (config
 * `ports` section) never bumps: a busy one throws. Each answered port is this run's until the
 * process ends, by a sign every other omega run asks for first: a UDP socket on `signOf(port)`.
 *
 * The RESOLVED map reaches sibling processes through `<projectDir>/.temp/ports.json` (a run on
 * test ports: `ports-test.json`) and spawned children through `OMEGA_<NAME>_PORT`. The website's
 * dev ORIGIN rides the same file, because a port alone cannot say the protocol.
 *
 * Under local HTTPS a consumer targets `https` (the mkcert proxy), never `hosting`, the
 * proxy's INTERNAL plain-http port. docs/shared/config.md § Port auto-allocation.
 */

const dgram = require('dgram');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { writeJson } = require('@omega.js/devkit/write-json');
const { refusal } = require('@omega.js/devkit/scaffold-guard');
const { isGone } = require('@omega.js/devkit/process-tree');
const { findBrandRoot } = require('./load.js');
// The env-var name and the port check are browser-safe, so they live beside
// the missing-fact error the browser chain also reads.
const { envName, parsePort } = require('./dev-facts.js');

// The classic defaults every framework has always used — allocation starts
// here, and single-brand dev never leaves them.
const CLASSIC_PORTS = {
  auth: 9099,
  functions: 5001,
  firestore: 8080,
  database: 9000,
  hosting: 5002,
  storage: 9199,
  pubsub: 8085,
  ui: 4050,
  // The five firebase-tools picks by itself unless its config names them. `websocket` is Firestore's.
  hub: 4400,
  logging: 4500,
  eventarc: 9299,
  tasks: 9499,
  websocket: 9150,
  website: 4000,
  livereload: 35729,
  cdp: 9222,
};

// Every usual port of a local stack: the classics, and the inner ports behind the two HTTPS servers
// (web's 4443, the backend's 5443).
const LOCAL_PORTS = [...new Set([...Object.values(CLASSIC_PORTS), 4443, 5443])];

// How far above the usual ports a test run starts to look, so it never takes one a developer's stack wants.
const TEST_PORT_OFFSET = 20000;

// How far from a port its sign is. Never the port itself: firebase-tools' macOS check
// (`lsof -i :<port>`) lists a UDP socket too, and would refuse the run its own port.
const SIGN_OFFSET = 10000;
// A port with no room above has it below, by a distance of its own: a usual port's and its test port's
// would else be one number.
const HIGH_SIGN_OFFSET = -5000;
const MAX_PORT = 65535;

// The signs this process holds, port to open socket, and its looks under way (ownPort), port to answer.
const signs = new Map();
const looks = new Map();

// firebase-tools keeps hosting off this port, free or not, and serves it on the next one
const NO_HOSTING_PORT = 5001;

// A run on test ports has a file of its own: it never writes over, reads or removes the one of `npm start`.
const PORTS_FILE = 'ports.json';
const TEST_PORTS_FILE = 'ports-test.json';

// The dev website origin every surface assumes when no live website published
// one: the classic port, over the protocol `omega dev` speaks by default (the
// mkcert proxy). An assumption, and every fallback says so out loud.
const CLASSIC_DEV_ORIGIN = `https://localhost:${CLASSIC_PORTS.website}`;

// The bind errors that mean "this host has no such address family" (no IPv6),
// which a probe reads as free rather than busy.
const FAMILY_UNAVAILABLE = ['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EINVAL'];

// The connect errors that mean nobody is there: a refusal, or no such address family.
const NOBODY_ANSWERS = ['ECONNREFUSED', 'ENETUNREACH', ...FAMILY_UNAVAILABLE];

// How long an address gets to answer. Windows tries a refused connection three times over, which takes it seconds.
const ANSWER_LIMIT_MS = process.platform === 'win32' ? 4000 : 1000;

/**
 * Attempt one bind (the probe primitive). On macOS/BSD, wildcard and
 * specific-address listeners COEXIST on the same port, so no single bind
 * can see every listener; isTcpPortFree composes four.
 * @param {object} listenOptions - net listen options ({ port } = wildcard).
 * @param {boolean} [ignoreMissingFamily] - Treat address-family-unavailable
 *   errors (no IPv6 on this host) as free rather than busy.
 * @returns {Promise<boolean>} True when the bind succeeded.
 */
function bindProbe(listenOptions, ignoreMissingFamily = false) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (error) => {
      if (ignoreMissingFamily && FAMILY_UNAVAILABLE.includes(error.code)) {
        return resolve(true);
      }
      resolve(false);
    });
    server.listen(listenOptions, () => {
      server.close(() => resolve(true));
    });
  });
}

/**
 * Open one UDP socket on a family's wildcard, with no address reuse, so any
 * UDP socket already on the port fails it.
 * @param {'udp4'|'udp6'} type - Socket type; picks the wildcard (0.0.0.0 or ::).
 * @param {number} port - Port to bind.
 * @returns {Promise<{ socket?: object, error?: Error }>} The open socket, or why it could not be had.
 */
function openUdp(type, port) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket(type);
    socket.once('error', (error) => {
      socket.close();
      resolve({ error });
    });
    socket.bind({ port, address: type === 'udp4' ? '0.0.0.0' : '::' }, () => resolve({ socket }));
  });
}

/**
 * Attempt one UDP bind (the UDP twin of bindProbe).
 * @param {'udp4'|'udp6'} type - Socket type, as openUdp takes it.
 * @param {number} port - Port to probe.
 * @returns {Promise<boolean>} True when the bind succeeded. A host with no
 *   IPv6 reads free for `udp6`.
 */
async function udpProbe(type, port) {
  const { socket, error } = await openUdp(type, port);
  if (error) return type === 'udp6' && FAMILY_UNAVAILABLE.includes(error.code);

  await new Promise((resolve) => socket.close(resolve));
  return true;
}

/**
 * The number of a port's "taken" sign: 10,000 above it, or 5,000 below for a port above 55,535.
 * No usual port, test port or sign of either is on another's number.
 * @param {number} port - The port.
 * @returns {number}
 */
function signOf(port) {
  return port + (port + SIGN_OFFSET > MAX_PORT ? HIGH_SIGN_OFFSET : SIGN_OFFSET);
}

/**
 * Open a port's sign for this process: a UDP socket nothing is sent on. The system gives it to one
 * program only and closes it with the process, a crash or a `kill -9` included. It never keeps the
 * process alive.
 * @param {number} port - The port.
 * @returns {Promise<'opened'|'held'|'taken'>} Whether this call opened it, this process had it, or another program has it.
 */
async function openSign(port) {
  if (signs.has(port)) return 'held';

  const { socket } = await openUdp('udp4', signOf(port));
  // Of two calls of this process at once the first has it by now, and it counts for both
  if (!socket) return signs.has(port) ? 'held' : 'taken';

  socket.unref();
  signs.set(port, socket);
  return 'opened';
}

/** Give a port's sign back. Nothing to do for one a parent holds in this process's place. */
function dropSign(port) {
  signs.get(port)?.close();
  signs.delete(port);
}

/**
 * Is this port free of any TCP listener? Four binds, all must succeed: 127.0.0.1, ::1, 0.0.0.0
 * and the bare `::` wildcard. On macOS/BSD specific-address and wildcard listeners coexist per
 * port, and so do the two wildcard families, so any single bind misses a holder. A host with no
 * IPv6 skips ::1. A run asks this alone right before its own server starts on the port.
 * @param {number} port - Port to probe.
 * @returns {Promise<boolean>} True when nothing listens on it over TCP.
 */
async function isTcpPortFree(port) {
  return (await bindProbe({ port, host: '127.0.0.1' }))
    && (await bindProbe({ port, host: '::1' }, true))
    && (await bindProbe({ port, host: '0.0.0.0' }))
    && (await bindProbe({ port }));
}

/**
 * Is no program on this port? The two UDP wildcards, then isTcpPortFree. A UDP socket counts,
 * since firebase-tools' macOS check (`lsof -i :<port> -sTCP:LISTEN`) lists it as taken.
 * A host with no IPv6 skips the UDP `::`. It never counts a sign, another run's or this one's:
 * resolvePorts asks for that. The look takes the port for a moment, so a run asks it only about one
 * it has the sign of, and isPortQuiet about any other.
 * @param {number} port - Port to probe.
 * @returns {Promise<boolean>} True when the port is free.
 */
async function isPortFree(port) {
  return (await udpProbe('udp4', port))
    && (await udpProbe('udp6', port))
    && isTcpPortFree(port);
}

/**
 * Does nobody answer at one address of this machine? No answer in time is a server that is busy or stuck.
 * @param {string} host - The address, by number: a name can stand for one of the two loopbacks alone.
 * @param {number} port - Port to ask.
 * @returns {Promise<boolean>} True on a refusal, or on a host without the address family.
 */
function isAddressQuiet(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host, timeout: ANSWER_LIMIT_MS });
    const answer = (quiet) => {
      socket.destroy();
      resolve(quiet);
    };
    socket.once('connect', () => answer(false));
    socket.once('timeout', () => answer(false));
    socket.once('error', ({ code }) => answer(NOBODY_ANSWERS.includes(code)));
  });
}

/**
 * Does no server answer on this port of this machine? A connection to each loopback address, closed at
 * once: it takes no port, so it may ask about one another run is about to serve on.
 * @param {number} port - Port to ask.
 * @returns {Promise<boolean>} True when nothing answers.
 */
async function isPortQuiet(port) {
  const quiet = await Promise.all(['127.0.0.1', '::1'].map((host) => isAddressQuiet(host, port)));
  return quiet.every(Boolean);
}

/**
 * The error of a port another program took while a local server started on it:
 * whoever gave the port out ends with this instead of going on with it.
 * @param {number} port - The lost port.
 * @param {string} name - What it was for: `website`, `https` or `hosting`.
 * @returns {Error} A refusal, printed as its message alone, with the port as `lostPort`.
 */
function lostPortError(port, name) {
  return Object.assign(
    refusal(`Port ${port} (${name}) was taken while the server started, so nothing here answers on it. Run the command again.`),
    { lostPort: port },
  );
}

/**
 * The refusal of a pinned NO_HOSTING_PORT that firebase would serve hosting on.
 * @param {string} pinnedVia - Where the pin was made: `--port`, or `config ports.<name>`.
 * @returns {Error}
 */
function noHostingPortError(pinnedVia) {
  return new Error(`Port ${NO_HOSTING_PORT} (pinned via ${pinnedVia}) is one firebase never serves hosting on: pick another`);
}

/**
 * The refusal of a pinned port something else already holds.
 * @param {number} port - The pinned port.
 * @param {string} pinnedVia - Where the pin was made: `--port`, or `config ports.<name>`.
 * @param {object} [options]
 * @param {boolean} [options.pair] - It takes the next port too (resolvePorts' `pairs`), which may be the held one.
 * @returns {Error}
 */
function takenPortError(port, pinnedVia, { pair = false } = {}) {
  const next = pair ? `, or ${port + 1} is, where firebase puts the functions` : '';
  return new Error(`Port ${port} (pinned via ${pinnedVia}) is already in use${next}: free it or pick another`);
}

/**
 * Whether a run is on test ports: the one switch, for where it looks for its ports and which file it keeps them in.
 * @param {object} [env] - Read for `OMEGA_TEST_PORTS` (defaults to process.env).
 * @returns {boolean}
 */
function onTestPorts(env = process.env) {
  return env.OMEGA_TEST_PORTS === 'true';
}

/**
 * Where the search for a wanted port starts: a usual port's test number in a run on test ports, else the port.
 * @param {number} port - The wanted port.
 * @param {object} [options]
 * @param {object} [options.env] - As onTestPorts reads it.
 * @returns {number}
 */
function searchStart(port, { env } = {}) {
  return onTestPorts(env) && LOCAL_PORTS.includes(port) ? port + TEST_PORT_OFFSET : port;
}

/**
 * The line that names the ports a start moved off.
 * @param {string[]} bumped - The names that moved, as resolvePorts answers them.
 * @param {object} ports - The resolved map.
 * @returns {string}
 */
function movedPortsLine(bumped, ports) {
  return `Ports in use, moved: ${bumped.map((name) => `${name} to ${ports[name]}`).join(', ')}`;
}

/**
 * Make a port this run's own: its sign, then a look for a program on it. The sign comes first, since the look
 * binds the port, which would take it from a run that has it and is about to serve on it. With a program on it
 * the sign goes back, if this look opened it, for whoever wants the port once that program ends.
 * Two calls of this process at once share one look: each would else find the other's bind.
 * @param {number} port - The port.
 * @param {boolean} given - A parent keeps it for this run, so its sign may be the parent's.
 * @returns {Promise<boolean>} True when the port is free for this run.
 */
function ownPort(port, given) {
  if (!looks.has(port)) {
    looks.set(port, (async () => {
      const sign = await openSign(port);
      if (sign === 'taken' && !given) return false;
      if (await isPortFree(port)) return true;
      if (sign === 'opened') dropSign(port);
      return false;
    })().finally(() => looks.delete(port)));
  }
  return looks.get(port);
}

/**
 * Resolve a port map: a wanted port keeps its value when free, and bumps +1 until free. Each is this run's own (ownPort) until the process ends.
 * @param {object} options
 * @param {object} options.wanted - Name → desired port.
 * @param {object} [options.pins] - Name → port from config `ports`, used verbatim.
 * @param {Set<number>} [options.claimed] - Ports no name may land on, shared across calls; each answer joins it.
 * @param {string[]} [options.hosting] - The names firebase serves hosting on, kept off NO_HOSTING_PORT.
 * @param {string[]} [options.pairs] - The names that take the next port too: `firebase serve` puts the functions there.
 * @param {number[]} [options.given] - Ports a parent keeps for this run: free for it, though the parent has the sign.
 * @param {object} [options.env] - As onTestPorts reads it.
 * @returns {Promise<{ ports: object, bumped: string[] }>} Map + the names that moved. Throws on a pin that cannot be had.
 */
async function resolvePorts({ wanted, pins = {}, claimed = new Set(), hosting = ['hosting'], pairs = [], given = [], env }) {
  const ports = {};
  const bumped = [];

  // One port, or a pair, whose first goes back when the second is taken
  const take = async (port, pair) => {
    if (claimed.has(port)) return false;
    claimed.add(port);

    const had = signs.has(port) || looks.has(port);
    if (await ownPort(port, given.includes(port))) {
      if (!pair || (await take(port + 1, false))) return true;
      if (!had) dropSign(port);
    }
    claimed.delete(port);
    return false;
  };

  for (const [name, wantedPort] of Object.entries(wanted)) {
    const pin = pins[name];
    const pair = pairs.includes(name);
    const neverServed = (port) => port === NO_HOSTING_PORT && hosting.includes(name);

    if (typeof pin === 'number') {
      if (neverServed(pin)) throw noHostingPortError(`config ports.${name}`);
      if (!(await take(pin, pair))) throw takenPortError(pin, `config ports.${name}`, { pair });
      ports[name] = pin;
      continue;
    }

    const start = searchStart(wantedPort, { env });
    let candidate = start;
    while (neverServed(candidate) || !(await take(candidate, pair))) {
      candidate += 1;
    }

    if (candidate !== start) {
      bumped.push(name);
    }
    ports[name] = candidate;
  }

  return { ports, bumped };
}

/**
 * The ports file of whoever writes or reads it: a run on test ports has one of its own.
 * @param {string} projectDir - The project directory (owns `.temp/`).
 * @param {object} [options]
 * @param {object} [options.env] - The writer's or the reader's, as onTestPorts reads it.
 * @returns {string} Its path.
 */
function portsFile(projectDir, { env } = {}) {
  return path.join(projectDir, '.temp', onTestPorts(env) ? TEST_PORTS_FILE : PORTS_FILE);
}

/**
 * Publish the resolved map for sibling processes of the same brand.
 * @param {string} projectDir - The project directory (owns `.temp/`).
 * @param {object} ports - Resolved name → port map.
 * @param {object} [facts] - Resolved non-port facts published beside the map
 *   ({ origin }, the website's resolved dev origin, protocol included).
 * @param {object} [options] - `env`, as portsFile takes it.
 * @returns {string} The file path written.
 */
function writePortsFile(projectDir, ports, facts = {}, options) {
  const file = portsFile(projectDir, options);
  writeJson(file, { ports, ...facts, pid: process.pid, startedAt: new Date().toISOString() });
  return file;
}

/**
 * Read a live ports file's WHOLE payload (the map plus the facts published
 * beside it). Returns null when absent, unparseable, or stale (the writing
 * process has exited).
 * @param {string} projectDir - The project directory.
 * @param {object} [options] - `env`, as portsFile takes it.
 * @returns {object|null} The parsed payload, or null.
 */
function readPortsData(projectDir, options) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(portsFile(projectDir, options), 'utf8'));
  } catch (error) {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || !parsed.ports) {
    return null;
  }

  // Stale check: the allocator deletes the file on clean shutdown, so a
  // surviving file whose writer is gone is a crash leftover: ignore it.
  return parsed.pid && isGone(parsed) ? null : parsed;
}

/**
 * Read a live ports file. Returns null when absent, unparseable, or stale
 * (the writing process has exited).
 * @param {string} projectDir - The project directory.
 * @param {object} [options] - `env`, as portsFile takes it.
 * @returns {object|null} The resolved name → port map, or null.
 */
function readPortsFile(projectDir, options) {
  const data = readPortsData(projectDir, options);
  return data ? data.ports : null;
}

/**
 * The map of whatever stack runs in a target, for one who looks into its database or asks whether one is up:
 * the one of `npm start` first, else a test run's. `omega test` joins the former alone, so it reads each file by itself.
 * @param {string} projectDir - The project directory.
 * @returns {object|null} The resolved name → port map, or null when neither runs.
 */
function readRunningPorts(projectDir) {
  return readPortsFile(projectDir, { env: {} }) || readPortsFile(projectDir, { env: { OMEGA_TEST_PORTS: 'true' } });
}

/**
 * Remove the ports file (clean shutdown), when this process wrote it: another run's stays.
 * @param {string} projectDir - The project directory.
 * @param {object} [options] - `env`, as portsFile takes it.
 */
function clearPortsFile(projectDir, options) {
  if (readPortsData(projectDir, options)?.pid === process.pid) fs.rmSync(portsFile(projectDir, options), { force: true });
}

/**
 * Merge the live ports files of the sibling targets in the same brand: a running backend's
 * resolved emulator map, as the target beside it sees it. Empty with no brand root.
 *
 * Read at USE time, never once at boot: a boot-time read races the sibling that has not
 * booted yet and goes stale the moment an emulator restarts on new numbers.
 * @param {string} targetDir - The reading target's root (its own file is skipped).
 * @param {object} [options] - `env`, as portsFile takes it.
 * @returns {object} Merged name → port map.
 */
function readSiblingPorts(targetDir, options) {
  const merged = {};

  for (const dir of siblingTargetDirs(targetDir)) {
    Object.assign(merged, readPortsFile(dir, options) || {});
  }

  return merged;
}

/**
 * The resolved dev WEBSITE ORIGIN a sibling target of the same brand published —
 * protocol and port together, because a port alone cannot say whether the dev
 * server speaks TLS (mkcert is the default) and every client that links to the
 * website in dev needs the whole origin.
 *
 * Read at USE time like readSiblingPorts, and null when no sibling is live —
 * the caller falls back to the classic assumption and says so.
 * @param {string} targetDir - The reading target's root (its own file is skipped).
 * @param {object} [options] - `env`, as portsFile takes it.
 * @returns {string|null} The published origin, or null.
 */
function readSiblingOrigin(targetDir, options) {
  for (const dir of siblingTargetDirs(targetDir)) {
    const origin = readPortsData(dir, options)?.origin;
    if (origin) {
      return origin;
    }
  }

  return null;
}

/**
 * The sibling target dirs of the target that asks: every `targets/<name>` of
 * the same brand except its own. No brand root (standalone consumer) → none.
 * @param {string} targetDir - The reading target's root.
 * @returns {string[]} Absolute sibling target dirs.
 */
function siblingTargetDirs(targetDir) {
  const brandRoot = findBrandRoot(targetDir);
  if (!brandRoot) {
    return [];
  }

  const targetsDir = path.join(brandRoot, 'targets');
  const dirs = [];

  for (const entry of fs.existsSync(targetsDir) ? fs.readdirSync(targetsDir, { withFileTypes: true }) : []) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) {
      continue;
    }
    const dir = path.join(targetsDir, entry.name);
    if (path.resolve(dir) === path.resolve(targetDir)) {
      continue;
    }
    dirs.push(dir);
  }

  return dirs;
}

/**
 * Resolved map → the OMEGA_*_PORT env block to inject into spawned children.
 * @param {object} ports - Resolved name → port map.
 * @returns {object} Env var name → string port.
 */
function portsToEnv(ports) {
  const env = {};
  for (const [name, port] of Object.entries(ports)) {
    env[envName(name)] = String(port);
  }
  return env;
}

/**
 * Read a port from the environment (`OMEGA_<NAME>_PORT`).
 * @param {string} name - Port name ('auth', 'hosting', ...).
 * @param {object} [options]
 * @param {object} [options.env] - Env object (defaults to process.env).
 * @returns {number|null} The port, or null when unset/invalid.
 */
function envPort(name, { env = process.env } = {}) {
  return parsePort(env[envName(name)]);
}

/**
 * Every `OMEGA_<NAME>_PORT` in an environment as a resolved map — the inverse
 * of portsToEnv, for a spawned child reading the whole map its parent
 * injected rather than one name at a time.
 * @param {object} [options]
 * @param {object} [options.env] - Env object (defaults to process.env).
 * @returns {object} Name → port map (lowercased names, invalid values dropped).
 */
function envPorts({ env = process.env } = {}) {
  const ports = {};
  for (const key of Object.keys(env)) {
    const match = /^OMEGA_([A-Z0-9]+)_PORT$/.exec(key);
    if (!match) {
      continue;
    }
    const name = match[1].toLowerCase();
    const port = envPort(name, { env });
    if (port) {
      ports[name] = port;
    }
  }
  return ports;
}

module.exports = {
  CLASSIC_PORTS,
  CLASSIC_DEV_ORIGIN,
  LOCAL_PORTS,
  TEST_PORT_OFFSET,
  FAMILY_UNAVAILABLE,
  isPortFree,
  isTcpPortFree,
  isPortQuiet,
  signOf,
  lostPortError,
  NO_HOSTING_PORT,
  noHostingPortError,
  takenPortError,
  onTestPorts,
  searchStart,
  movedPortsLine,
  resolvePorts,
  writePortsFile,
  readPortsFile,
  readRunningPorts,
  clearPortsFile,
  readSiblingPorts,
  readSiblingOrigin,
  envName,
  portsToEnv,
  envPort,
  envPorts,
};
