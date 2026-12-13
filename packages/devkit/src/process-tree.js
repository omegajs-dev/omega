/**
 * The one reader of the process table and of one process, the one walk from a pid to everything
 * under it, and the ask (SIGTERM), grace and force (SIGKILL) the test runner
 * and the backend emulator end pids with. The table is read once, while the
 * tree is still linked: an orphan is handed to PID 1, and the walk loses it.
 *
 * A failed read throws, never an empty or partial table: no rows would read as
 * no processes. Windows has no `ps`, so there the table is empty.
 *
 * Stdlib-only on purpose: a vendored module must not push a dependency onto
 * its hosts.
 */

const { execFileSync } = require('child_process');

// The four fields of a process a caller needs.
const PROCESS_FIELDS = 'pid=,ppid=,uid=,command=';

// A busy machine prints a few hundred KB of table, and a command line can be
// long; the default 1MB buffer is a limit this must never bump into.
const PROCESS_TABLE_MAX_BUFFER = 16 * 1024 * 1024;
const PROCESS_READ_TIMEOUT_MS = 5000;

// How long an asked process gets before it is forced, and how often the wait looks.
const STOP_GRACE_MS = 2000;
const POLL_INTERVAL_MS = 100;

/**
 * Rows from one `ps -A -o pid=,ppid=,uid=,command=` snapshot.
 *
 * A line that does not read as three numbers and a command is dropped rather
 * than guessed at: a half-parsed row would be a kill order built on nothing.
 * @param {string} text - The raw ps output.
 * @returns {Array<{pid: number, ppid: number, uid: number, command: string}>}
 */
function parseProcessTable(text) {
  return String(text || '')
    .split('\n')
    .map(parseProcessRow)
    .filter((row) => row !== null);
}

// One printed line as a row, null for one that is none. ps escapes a newline inside a command.
function parseProcessRow(line) {
  const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
  if (!match) return null;
  return { pid: Number(match[1]), ppid: Number(match[2]), uid: Number(match[3]), command: match[4] };
}

/**
 * What one `ps` printed. A Ctrl+C at the terminal ends the `ps` with it, so a
 * read a signal cut short is made again.
 * @param {string[]} args - The ps arguments.
 * @param {string} what - What is being read, named by the error.
 * @returns {string} The raw ps output.
 * @throws {Error} When ps could not be run or failed, with its reason and node's own error as the cause.
 */
function runPs(args, what) {
  const deadline = Date.now() + PROCESS_READ_TIMEOUT_MS;
  for (;;) {
    try {
      return execFileSync('ps', args, {
        encoding: 'utf8',
        maxBuffer: PROCESS_TABLE_MAX_BUFFER,
        timeout: PROCESS_READ_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      // Node's own kill, on its timeout or a full buffer, carries a code beside the signal.
      const cutShort = Boolean(error.signal) && error.code === undefined;
      if (!cutShort || Date.now() > deadline) {
        throw new Error(`${what} could not be read: ${error.message.trim()}`, { cause: error });
      }
    }
  }
}

/**
 * One `ps -A` snapshot of the whole machine, as ps printed it.
 * @returns {string} The raw ps output, '' on Windows.
 * @throws {Error} As runPs.
 */
function readProcessTableText() {
  return process.platform === 'win32' ? '' : runPs(['-A', '-o', PROCESS_FIELDS], 'the process table');
}

/**
 * One process right now.
 * @param {number|string} pid - The pid to read.
 * @returns {{pid: number, ppid: number, uid: number, command: string}|null} Null when ps says it is
 *   gone (exit 1 with nothing printed), and on Windows.
 * @throws {Error} As runPs, and for a read that answered no row: neither says the process is gone.
 */
function readProcessRow(pid) {
  if (process.platform === 'win32') return null;

  let text;
  try {
    text = runPs(['-o', PROCESS_FIELDS, '-p', String(pid)], `process ${pid}`);
  } catch (error) {
    const { status, stdout, stderr } = error.cause;
    if (status === 1 && `${stdout}${stderr}`.trim() === '') return null;
    throw error;
  }
  const row = parseProcessRow(text.trimEnd());
  if (row === null) throw new Error(`process ${pid} could not be read: ps printed no row`);
  return row;
}

/**
 * One snapshot of the whole machine, as rows.
 * @returns {Array<{pid: number, ppid: number, uid: number, command: string}>} No rows on Windows.
 * @throws {Error} As readProcessTableText.
 */
function readProcessTable() {
  return parseProcessTable(readProcessTableText());
}

/**
 * Every process under `pid` in one snapshot, children before grandchildren.
 * A child in its own session or process group still names its parent, so it is found.
 * @param {Array<{pid: number, ppid: number}>} rows - From readProcessTable.
 * @param {number} pid - The root; it is not in the answer.
 * @returns {number[]} The descendants' pids.
 */
function descendantsOf(rows, pid) {
  const children = new Map();
  for (const row of rows) {
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(row.pid);
  }

  const found = new Set([pid]);
  const queue = [pid];
  while (queue.length > 0) {
    for (const child of children.get(queue.shift()) || []) {
      if (found.has(child)) continue;
      found.add(child);
      queue.push(child);
    }
  }
  found.delete(pid);
  return [...found];
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function alivePids(pids) {
  return pids.filter(isAlive);
}

// One refusal never stops the rest of the list. Only ESRCH means the process is
// gone; one that refuses the signal (EPERM) is still alive, and the wait sees it.
function signalOne(kill, pid, name) {
  try {
    kill(pid, name);
    return true;
  } catch (error) {
    return false;
  }
}

/**
 * SIGKILL each of these processes, before any await: for a run that ends now.
 * @param {number[]} pids - The processes to end.
 */
function killNow(pids) {
  for (const pid of pids) signalOne(process.kill, pid, 'SIGKILL');
}

async function waitGone(pids, ms, alive) {
  if (pids.length === 0) return [];
  const deadline = Date.now() + ms;
  let remaining = alive(pids);
  while (remaining.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    remaining = alive(remaining);
  }
  return remaining;
}

/**
 * End a set of processes: SIGTERM to each, `grace` ms for them to leave, then
 * SIGKILL to each survivor `mayForce` allows, and the same wait again.
 * @param {number[]} pids - The processes to end.
 * @param {object} [options]
 * @param {number} [options.grace] - Milliseconds a process gets after each signal.
 * @param {Function} [options.mayForce] - `(pid) => boolean`, asked per survivor right before its SIGKILL; false spares it.
 * @param {Function} [options.alive] - `(pids) => pids` still alive; the default is `process.kill(pid, 0)` (`EPERM` is alive).
 * @param {Function} [options.kill] - `(pid, signal)`, the signal sender; the default is `process.kill`.
 * @returns {Promise<{forced: number[], spared: number[], left: number[]}>} The pids the SIGKILL reached,
 *   the survivors `mayForce` refused, and those it allowed still alive after the second grace (one stuck in the kernel).
 */
async function endProcesses(pids, {
  grace = STOP_GRACE_MS,
  mayForce = () => true,
  alive = alivePids,
  kill = process.kill,
} = {}) {
  for (const pid of pids) signalOne(kill, pid, 'SIGTERM');
  const survivors = await waitGone(pids, grace, alive);

  const forced = [];
  const spared = [];
  const doomed = [];
  for (const pid of survivors) {
    if (!mayForce(pid)) {
      spared.push(pid);
      continue;
    }
    doomed.push(pid);
    if (signalOne(kill, pid, 'SIGKILL')) forced.push(pid);
  }

  const left = await waitGone(doomed, grace, alive);
  return { forced, spared, left };
}

module.exports = {
  readProcessTable,
  readProcessTableText,
  readProcessRow,
  parseProcessTable,
  descendantsOf,
  endProcesses,
  killNow,
  isAlive,
  STOP_GRACE_MS,
};
