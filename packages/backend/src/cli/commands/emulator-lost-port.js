/**
 * A port another stack took between the allocator's probe and firebase-tools'
 * bind: read out of the child's output, tagged on the boot's error so the boot
 * retries once off it, and reported when the retry meets the same wall.
 */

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

module.exports = { addressInUsePort, formatAddressInUseFailure, tagLostPort };
