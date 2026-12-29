/**
 * Loopback ports nothing listens on right now, for a suite that starts a local server of its
 * own: `freePort()` answers one the system hands out, `freePorts(names)` a map of them for a
 * run that is told its ports. Run as a program, this file is the child that picks such a map.
 */
const { execFile } = require('node:child_process');
const { randomInt } = require('node:crypto');
const net = require('node:net');
const { promisify } = require('node:util');

// Where a map is picked: under the ports any system hands out by itself, and clear of the usual ports, the
// test ports (from 24000), the signs of both, and the signs of its own numbers (from 30000).
const FIRST = 20000;
const LAST = 23999;

/** @returns {Promise<number>} A port nothing listens on right now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * A free port for each name, in a row from a random start. Picked in a child that has ended by the answer,
 * so this process keeps none of them, and a run it starts can take them as pins.
 * @param {string[]} names - The ports' names.
 * @param {object} [options]
 * @param {number} [options.apart] - How far from each other two neighbours are.
 * @returns {Promise<Object<string, number>>} Name to port.
 */
async function freePorts(names, { apart = 1 } = {}) {
  const { stdout } = await promisify(execFile)(process.execPath, [__filename, String(apart), ...names]);
  return JSON.parse(stdout);
}

/** The child's half: rows are tried until every port of one is free. Its process ends with the pick, and the signs with it. */
async function pick(apart, names) {
  // Loaded here alone: every suite loads this file, and the child is the one that asks
  const { resolvePorts } = require('@omega.js/config');
  const width = names.length * apart;

  for (;;) {
    const start = FIRST + randomInt(Math.floor((LAST - FIRST + 1) / width)) * width;
    const wanted = Object.fromEntries(names.map((name, at) => [name, start + at * apart]));
    const { ports, bumped } = await resolvePorts({ wanted });
    if (bumped.length === 0) return ports;
  }
}

if (require.main === module) {
  const [, , apart, ...names] = process.argv;
  pick(Number(apart), names).then((ports) => console.log(JSON.stringify(ports)));
}

module.exports = { freePort, freePorts };
