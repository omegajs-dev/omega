/**
 * Port auto-allocation: classic defaults, probe at boot, bump +1 if taken. A pin (config
 * `ports` section) never bumps: a busy one throws.
 *
 * The RESOLVED map reaches sibling processes through `<projectDir>/.temp/ports.json` and
 * spawned children through `OMEGA_<NAME>_PORT`. The website's dev ORIGIN rides the same
 * file, because a port alone cannot say the protocol.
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
  // The firebase emulator hub: firebase-tools' own fixed default, shared by
  // every stack on the machine rather than allocated per run.
  hub: 4400,
  ui: 4050,
  website: 4000,
  livereload: 35729,
  cdp: 9222,
};

// firebase-tools keeps hosting off this port, free or not, and serves it on the next one
const NO_HOSTING_PORT = 5001;

const PORTS_FILE = 'ports.json';

// The dev website origin every surface assumes when no live website published
// one: the classic port, over the protocol `omega dev` speaks by default (the
// mkcert proxy). An assumption, and every fallback says so out loud.
const CLASSIC_DEV_ORIGIN = `https://localhost:${CLASSIC_PORTS.website}`;

// The bind errors that mean "this host has no such address family" (no IPv6),
// which a probe reads as free rather than busy.
const FAMILY_UNAVAILABLE = ['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EINVAL'];

/**
 * Attempt one bind (the probe primitive). On macOS/BSD, wildcard and
 * specific-address listeners COEXIST on the same port, so no single bind
 * can see every listener; isPortFree composes four TCP binds and two UDP.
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
 * Attempt one UDP bind on a family's wildcard (the UDP twin of bindProbe),
 * with no address reuse, so any UDP socket already on the port fails it.
 * @param {'udp4'|'udp6'} type - Socket type; picks the wildcard (0.0.0.0 or ::).
 * @param {number} port - Port to probe.
 * @returns {Promise<boolean>} True when the bind succeeded. A host with no
 *   IPv6 reads free for `udp6`.
 */
function udpProbe(type, port) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket(type);
    socket.once('error', (error) => {
      socket.close();
      if (type === 'udp6' && FAMILY_UNAVAILABLE.includes(error.code)) {
        return resolve(true);
      }
      resolve(false);
    });
    socket.bind({ port, address: type === 'udp4' ? '0.0.0.0' : '::' }, () => {
      socket.close(() => resolve(true));
    });
  });
}

/**
 * Is this port free for a dev server to take? SIX binds, all must succeed.
 * Four TCP (127.0.0.1, ::1, 0.0.0.0, and the bare `::` wildcard): on
 * macOS/BSD specific-address and wildcard listeners coexist per port, and
 * so do the two wildcard families, so any single bind misses a holder.
 * Two UDP (the 0.0.0.0 and `::` wildcards): firebase-tools' macOS check
 * (`lsof -i :<port> -sTCP:LISTEN`) still lists a UDP socket as taken.
 * A host with no IPv6 skips ::1 and the UDP `::`.
 * @param {number} port - Port to probe.
 * @returns {Promise<boolean>} True when the port is free.
 */
async function isPortFree(port) {
  return (await bindProbe({ port, host: '127.0.0.1' }))
    && (await bindProbe({ port, host: '::1' }, true))
    && (await bindProbe({ port, host: '0.0.0.0' }))
    && (await bindProbe({ port }))
    && (await udpProbe('udp4', port))
    && (await udpProbe('udp6', port));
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
 * Resolve a port map: each wanted port keeps its value when free, bumps +1 until free
 * when taken.
 * @param {object} options
 * @param {object} options.wanted - Name → desired port.
 * @param {object} [options.pins] - Name → port from config `ports`, used verbatim.
 * @param {Set<number>} [options.claimed] - Ports already claimed in this process run,
 *   shared across resolvePorts calls so two names never land on one number.
 * @param {string[]} [options.hosting] - The names firebase serves hosting on, kept off NO_HOSTING_PORT.
 * @returns {Promise<{ ports: object, bumped: string[] }>} Map + the names that moved.
 * @throws {Error} When a pinned port is busy, or one firebase never serves hosting on.
 */
async function resolvePorts({ wanted, pins = {}, claimed = new Set(), hosting = ['hosting'] }) {
  const ports = {};
  const bumped = [];

  for (const [name, wantedPort] of Object.entries(wanted)) {
    const pin = pins[name];
    const neverServed = (port) => port === NO_HOSTING_PORT && hosting.includes(name);

    if (typeof pin === 'number') {
      if (neverServed(pin)) throw noHostingPortError(`config ports.${name}`);
      if (claimed.has(pin) || !(await isPortFree(pin))) {
        throw new Error(`Port ${pin} (pinned via config ports.${name}) is already in use — free it or change the pin`);
      }
      ports[name] = pin;
      claimed.add(pin);
      continue;
    }

    let candidate = wantedPort;
    while (neverServed(candidate) || claimed.has(candidate) || !(await isPortFree(candidate))) {
      candidate += 1;
    }

    if (candidate !== wantedPort) {
      bumped.push(name);
    }
    ports[name] = candidate;
    claimed.add(candidate);
  }

  return { ports, bumped };
}

/**
 * Publish the resolved map for sibling processes of the same brand.
 * @param {string} projectDir - The project directory (owns `.temp/`).
 * @param {object} ports - Resolved name → port map.
 * @param {object} [facts] - Resolved non-port facts published beside the map
 *   ({ origin }, the website's resolved dev origin — protocol included).
 * @returns {string} The file path written.
 */
function writePortsFile(projectDir, ports, facts = {}) {
  const file = path.join(projectDir, '.temp', PORTS_FILE);
  writeJson(file, { ports, ...facts, pid: process.pid, startedAt: new Date().toISOString() });
  return file;
}

/**
 * Read a live ports file's WHOLE payload (the map plus the facts published
 * beside it). Returns null when absent, unparseable, or stale (the writing
 * process has exited).
 * @param {string} projectDir - The project directory.
 * @returns {object|null} The parsed payload, or null.
 */
function readPortsData(projectDir) {
  const file = path.join(projectDir, '.temp', PORTS_FILE);

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || !parsed.ports) {
    return null;
  }

  // Stale check: the allocator deletes the file on clean shutdown, so a
  // surviving file with a dead pid is a crash leftover — ignore it.
  if (parsed.pid) {
    try {
      process.kill(parsed.pid, 0);
    } catch (error) {
      return null;
    }
  }

  return parsed;
}

/**
 * Read a live ports file. Returns null when absent, unparseable, or stale
 * (the writing process has exited).
 * @param {string} projectDir - The project directory.
 * @returns {object|null} The resolved name → port map, or null.
 */
function readPortsFile(projectDir) {
  const data = readPortsData(projectDir);
  return data ? data.ports : null;
}

/**
 * Remove the ports file (clean shutdown).
 * @param {string} projectDir - The project directory.
 */
function clearPortsFile(projectDir) {
  try {
    fs.unlinkSync(path.join(projectDir, '.temp', PORTS_FILE));
  } catch (error) {
    // Absent is fine.
  }
}

/**
 * Merge the live ports files of the sibling targets in the same brand: a running backend's
 * resolved emulator map, as the target beside it sees it. Empty with no brand root.
 *
 * Read at USE time, never once at boot: a boot-time read races the sibling that has not
 * booted yet and goes stale the moment an emulator restarts on new numbers.
 * @param {string} targetDir - The reading target's root (its own file is skipped).
 * @returns {object} Merged name → port map.
 */
function readSiblingPorts(targetDir) {
  const merged = {};

  for (const dir of siblingTargetDirs(targetDir)) {
    Object.assign(merged, readPortsFile(dir) || {});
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
 * @returns {string|null} The published origin, or null.
 */
function readSiblingOrigin(targetDir) {
  for (const dir of siblingTargetDirs(targetDir)) {
    const origin = readPortsData(dir)?.origin;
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
  FAMILY_UNAVAILABLE,
  isPortFree,
  lostPortError,
  NO_HOSTING_PORT,
  noHostingPortError,
  resolvePorts,
  writePortsFile,
  readPortsFile,
  clearPortsFile,
  readSiblingPorts,
  readSiblingOrigin,
  envName,
  portsToEnv,
  envPort,
  envPorts,
};
