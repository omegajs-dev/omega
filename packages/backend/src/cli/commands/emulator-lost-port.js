/**
 * A port another stack took between the allocator's probe and firebase-tools'
 * bind: read out of the child's output, tagged on the boot's error so the boot
 * retries once off it (bootPastLostPort), and reported when the retry meets the same wall.
 */
const fs = require('node:fs');
const path = require('node:path');

/**
 * The allocated port firebase-tools just failed to bind, or null: matched against
 * this run's own allocation, since each layer words the failure its own way
 * (`127.0.0.1:9099`, `:::9099`, `Port 9099 is not open`). A java emulator's own
 * failed bind names no port at all; the boot reads that one off the ports still held.
 * @param {string} text - A chunk of the child's output.
 * @param {number[]} ports - This attempt's allocated ports.
 * @returns {number|null}
 */
function addressInUsePort(text, ports) {
  const allocated = new Set(ports);

  for (const line of String(text || '').split('\n')) {
    if (!/EADDRINUSE|Port \d+ is not open/i.test(line)) {
      continue;
    }

    for (const [number] of line.matchAll(/\d+/g)) {
      if (allocated.has(Number(number))) {
        return Number(number);
      }
    }
  }

  return null;
}

/**
 * The port a firebase-tools that died ahead of ready could not bind, one it picked itself among them:
 * it probes and then binds the hub, logging, Eventarc and Cloud Tasks ports on its own, so of two stacks
 * starting together one can lose such a port. It prints `An unexpected error has occurred.` for that, and
 * its debug log alone names the port.
 * @param {string} projectDir - Where firebase-tools writes `firebase-debug.log`.
 * @returns {function(): number|null} Reads what was logged since this call; null when no port was lost.
 */
function portLostInCrash(projectDir) {
  const file = path.join(projectDir, 'firebase-debug.log');
  const read = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  const before = read().length;

  return () => {
    const lost = /listen EADDRINUSE: address already in use \S*:(\d+)/.exec(read().slice(before));
    return lost === null ? null : Number(lost[1]);
  };
}

/**
 * The report for a boot whose retry hit the same wall.
 *
 * The holder is NAMED, never signalled: it is another session's live stack,
 * and this run has no proof of ownership over it, which is the same bar every
 * sweep clears before it sends a signal.
 * @param {{port: number, name: string|null}} failed - The port the retry could not bind.
 * @param {Array<{pid: number, command: string}>} holders - Who holds it now.
 * @returns {string}
 */
function formatAddressInUseFailure(failed, holders) {
  const named = `port ${failed.port}${failed.name ? ` (${failed.name})` : ''}`;
  const report = [`Emulator boot failed: ${named} was taken while the stack was coming up, and the bumped retry hit the same wall.`];

  for (const { pid, command } of holders) {
    report.push(`Port ${failed.port} is held by pid ${pid}${command ? `: ${command}` : ''}.`);
  }

  if (holders.length === 0) {
    report.push(`Nothing answers for port ${failed.port} now: whatever took it came and went inside this boot.`);
  }

  report.push(`Stop whatever keeps taking ${failed.port} and run this again. This run's stack was shut down; nothing of it is left running.`);

  return report.join('\n  ');
}

/**
 * The allocation's name for a port ('auth' for 9099), or null.
 * @param {object} ports - The resolved name to port map.
 * @param {number} port - The port to name.
 * @returns {string|null}
 */
function portName(ports, port) {
  const found = Object.entries(ports || {}).find(([, value]) => value === port);

  return found ? found[0] : null;
}

/**
 * Tag a failed boot's error with the port it lost, which is what makes the boot retry.
 * @param {Error} error - The boot's failure.
 * @param {object} ports - This attempt's resolved name to port map.
 * @param {number} port - The port something else took.
 * @returns {Error} The same error.
 */
function tagLostPort(error, ports, port) {
  return Object.assign(error, { addressInUsePort: port, addressInUseName: portName(ports, port) });
}

/**
 * Boot, and once more when a stranger took a port between the allocator's probe and the bind: the next
 * allocation moves off it. A second loss is no race, so it is reported with who holds the port. A run
 * that was asked to stop boots nothing more: the child's exit code does not say so, since firebase-tools
 * catches the signal and can exit 1, as a boot that lost a port does.
 * @param {function(Set<number>): Promise<object>} boot - One attempt, handed the ports it may not allocate.
 * @param {object} run
 * @param {function(): boolean} run.stopped - Whether the run was asked to stop.
 * @param {function(string): void} run.log - Prints the retry's line.
 * @param {function(number): Array<{pid: number, command: string}>} run.holdersOf - Who holds a port now.
 * @returns {Promise<object>} The attempt that came up.
 */
async function bootPastLostPort(boot, { stopped, log, holdersOf }) {
  const taken = new Set();
  const lostPort = (error) => (stopped() ? undefined : error?.addressInUsePort);

  try {
    return await boot(taken);
  } catch (error) {
    const port = lostPort(error);
    if (!port) throw error;
    taken.add(port);
    log(`Port ${port}${error.addressInUseName ? ` (${error.addressInUseName})` : ''} was taken while the stack came up; reallocating around it and booting once more.`);
  }

  try {
    return await boot(taken);
  } catch (error) {
    const port = lostPort(error);
    if (!port) throw error;
    throw new Error(formatAddressInUseFailure({ port, name: error.addressInUseName }, holdersOf(port)));
  }
}

module.exports = { addressInUsePort, portLostInCrash, formatAddressInUseFailure, tagLostPort, bootPastLostPort };
