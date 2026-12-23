/**
 * A port another program took between the allocator's probe and firebase-tools'
 * bind: read out of the child's output and its logs, tagged on the boot's error so the
 * boot retries once off it (bootPastLostPort), and reported when the retry meets the same wall.
 * A boot that died of a java emulator's other fault says what that emulator logged.
 */
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');

// Hosting's own line, `✔  hosting[<site>]: Local server: http://127.0.0.1:5002` (`+` on Windows).
// What an app logs is printed behind a `>`. The space at its end proves the number whole.
const HOSTING_LINE = /^(?:[✔+] {2})?hosting(?:\[[^\]]*\])?: Local server: \S+:(\d+)\s/m;

// The emulators firebase-tools runs as java programs, each writing to a log of its own.
const JAVA_EMULATORS = ['firestore', 'database', 'pubsub'];

// A line of such a log that names a fault: the logged error or the exception itself, never an indented stack frame,
// nor the options java prints at every healthy start (`Picked up JAVA_TOOL_OPTIONS: ...`), which can name an error class.
const CAUSE_LINE = /^(?!\s|(?:NOTE: )?Picked up ).*(?:SEVERE|ERROR|Error|Exception)/;
const CAUSE_LINES_SHOWN = 4;

/**
 * The allocated port firebase-tools just failed to bind, or null: matched against
 * this run's own allocation, since each layer words the failure its own way
 * (`127.0.0.1:9099`, `:::9099`, `Port 9099 is not open`). A java emulator's own
 * failed bind names no port at all; unboundJarPort reads that one out of its log.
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
 * Watch one start of firebase-tools for a hosting port it lost: hosting moves to the next free port with no
 * warning, and only the line it prints once it listens names that one. A later line is a second site's.
 * @param {number} port - The port hosting was given.
 * @returns {function(string): number|null} Handed each chunk of one stream: `port` once hosting listens on another one, else null.
 */
function hostingPortReader(port) {
  let served = null;
  // A chunk can end inside a line, which is read again with the next one
  let unfinished = '';

  return (text) => {
    if (served === null) {
      const read = unfinished + text;
      served = HOSTING_LINE.exec(stripVTControlCharacters(read))?.[1] ?? null;
      unfinished = read.slice(read.lastIndexOf('\n') + 1);
    }
    return served === null || Number(served) === port ? null : port;
  };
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
 * What the java emulators logged of a fault, read from the `<name>-debug.log` files firebase-tools writes over as
 * it starts each one: a file untouched since this call is an earlier boot's, and is left out.
 * @param {string} projectDir - Where firebase-tools writes the logs.
 * @returns {function(): Array<{name: string, causes: string[]}>} Each emulator that logged one, and every line that names it.
 */
function javaFaults(projectDir) {
  const writtenAt = (file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  const logs = JAVA_EMULATORS.map((name) => {
    const file = path.join(projectDir, `${name}-debug.log`);
    return { name, file, before: writtenAt(file) };
  });

  return () => logs
    .filter(({ file, before }) => writtenAt(file) !== before)
    .map(({ name, file }) => ({ name, causes: fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => CAUSE_LINE.test(line)) }))
    .filter(({ causes }) => causes.length > 0);
}

/**
 * Watch one boot for a java emulator that could not bind its port. The Pub/Sub one lives on, and firebase-tools
 * goes on with whatever answers there: the `BindException` in its log is the one trace.
 * @param {string} projectDir - Where firebase-tools writes the logs.
 * @param {object} ports - This attempt's resolved name to port map.
 * @returns {function(): number|null} The port of the emulator that logged one since this call, null for none.
 */
function unboundJarPort(projectDir, ports) {
  const readFaults = javaFaults(projectDir);

  return () => {
    const unbound = readFaults().find(({ causes }) => causes.some((line) => line.includes('BindException')));
    return ports[unbound?.name] ?? null;
  };
}

/**
 * Watch one boot for why its firebase died ahead of ready: of a port it lost, which tags the boot's error, or of
 * a fault in a java emulator, whose own words join the message. firebase-tools says neither on its output.
 * @param {string} projectDir - Where firebase-tools writes its logs.
 * @param {object} ports - This attempt's resolved name to port map.
 * @returns {function(Error, number[]): Error} Handed the boot's error and the ports still held once its stack is down, the same error.
 */
function crashReader(projectDir, ports) {
  const lostInCrash = portLostInCrash(projectDir);
  const readFaults = javaFaults(projectDir);
  const readUnbound = unboundJarPort(projectDir, ports);

  return (error, held) => {
    // No exit code is a boot that outwaited its limit, and from 128 up a signal ended it.
    if (!(error.exitCode > 0 && error.exitCode < 128)) return error;

    const faults = readFaults();
    // A port a stranger holds now is the one it lost only when no java emulator says what it died of.
    const lost = lostInCrash() ?? (faults.length > 0 ? readUnbound() : held[0]);
    if (lost) return tagLostPort(error, ports, lost);

    error.message = [error.message, ...faults.flatMap(({ name, causes }) => [`The ${name} emulator logged:`, ...causes.slice(-CAUSE_LINES_SHOWN)])].join('\n  ');
    return error;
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

module.exports = { addressInUsePort, hostingPortReader, unboundJarPort, crashReader, formatAddressInUseFailure, tagLostPort, bootPastLostPort };
