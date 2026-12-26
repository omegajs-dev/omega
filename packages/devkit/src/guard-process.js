/**
 * The helper guard.js starts beside a command: `node guard-process.js omega-guard`.
 * Its stdin is the command's pipe, one line per program: `+ <pid>` lists one with the
 * start it reads for it, `- <pid>` takes it off. At the pipe's end the command is gone,
 * and what is still listed is asked to end, with everything under it, then forced.
 */

const readline = require('node:readline');
const { STOP_SIGNALS, tableForStop } = require('./stop-signals.js');
const { withoutGuards } = require('./guard.js');
const { readProcessStart, descendantsOf, endProcesses } = require('./process-tree.js');

// When a process started, null once it is gone, or when it cannot be read: nothing proves that one, and the others still end.
function startOf(pid) {
  try {
    return readProcessStart(pid);
  } catch (error) {
    console.error(`omega: ${error.message}\nomega: a force end of its command may leave it running.`);
    return null;
  }
}

/**
 * End each listed program that still runs, and everything under it. A process is ended only
 * while its pid still has the start it was read with, so a reused pid is never signalled.
 * Another command's helper is left to end what its own command started.
 * @param {Array<{pid: number, start: string}>} listed - What the command started and did not see end.
 */
async function endListed(listed) {
  // A command that ended well waits for nothing here, and neither does what reads its stderr
  if (listed.length === 0) return;

  const roots = listed.filter(({ pid, start }) => startOf(pid) === start);
  const rows = tableForStop();
  const starts = new Map(roots.map(({ pid, start }) => [pid, start]));
  for (const pid of withoutGuards(roots.flatMap((root) => descendantsOf(rows, root.pid)), rows)) {
    if (!starts.has(pid)) starts.set(pid, startOf(pid));
  }

  await endProcesses([...starts.keys()].filter((pid) => starts.get(pid) !== null), {
    mayForce: (pid) => startOf(pid) === starts.get(pid),
    // Asked as start-program.js asks, with a Ctrl+C: the kit's script shell ends the run it keeps in a session of
    // its own, out of this walk's reach, on no other signal
    kill: (pid, signal) => process.kill(pid, signal === 'SIGTERM' ? 'SIGINT' : signal),
  });
}

// The command's own stop is the command's to answer: this ends by the pipe alone.
STOP_SIGNALS.forEach((signal) => process.on(signal, () => {}));

// The stderr it shares with the command may have gone with it, and a line that cannot be written must not end this
process.stderr.on('error', () => {});

const listed = new Map();
readline.createInterface({ input: process.stdin })
  .on('line', (line) => {
    const [, sign, digits] = /^([+-]) (\d+)$/.exec(line);
    const pid = Number(digits);
    if (sign === '-') {
      listed.delete(pid);
      return;
    }

    const start = startOf(pid);
    if (start !== null) listed.set(pid, { pid, start });
  })
  .on('close', () => endListed([...listed.values()]));
