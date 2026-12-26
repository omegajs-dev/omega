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

const fs = require('node:fs');
const os = require('node:os');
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
 * @param {object} [options]
 * @param {object} [options.env] - The environment ps runs in and is found on (default: process.env).
 * @returns {string} The raw ps output.
 * @throws {Error} When ps could not be run or failed, with its reason and node's own error as the cause.
 */
function runPs(args, what, { env = process.env } = {}) {
  const deadline = Date.now() + PROCESS_READ_TIMEOUT_MS;
  for (;;) {
    try {
      return execFileSync('ps', args, {
        env,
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
 * @param {object} [options] - `env`, as runPs takes it.
 * @returns {string} The raw ps output, '' on Windows.
 * @throws {Error} As runPs.
 */
function readProcessTableText(options) {
  return process.platform === 'win32' ? '' : runPs(['-A', '-o', PROCESS_FIELDS], 'the process table', options);
}

/**
 * Some fields of one process, as ps printed them.
 * @param {string} fields - The ps fields.
 * @param {number|string} pid - The pid to read.
 * @param {string} what - What is being read, named by the error.
 * @param {object} [options] - `env`, as runPs takes it.
 * @returns {string|null} Null when ps says it is gone (exit 1 with nothing printed), and on Windows.
 * @throws {Error} As runPs.
 */
function readOnePs(fields, pid, what, options) {
  if (process.platform === 'win32') return null;

  try {
    return runPs(['-o', fields, '-p', String(pid)], what, options);
  } catch (error) {
    const { status, stdout, stderr } = error.cause;
    if (status === 1 && `${stdout}${stderr}`.trim() === '') return null;
    throw error;
  }
}

/**
 * One process right now.
 * @param {number|string} pid - The pid to read.
 * @param {object} [options] - `env`, as runPs takes it.
 * @returns {{pid: number, ppid: number, uid: number, command: string}|null} Null when ps says it is
 *   gone (exit 1 with nothing printed), and on Windows.
 * @throws {Error} As runPs, and for a read that answered no row: neither says the process is gone.
 */
function readProcessRow(pid, options) {
  const text = readOnePs(PROCESS_FIELDS, pid, `process ${pid}`, options);
  if (text === null) return null;
  const row = parseProcessRow(text.trimEnd());
  if (row === null) throw new Error(`process ${pid} could not be read: ps printed no row`);
  return row;
}

/**
 * The process group of every process, in one read: one `ps` per process holds a signal back for
 * as long as they all take.
 * @param {object} [options] - `env`, as runPs takes it.
 * @returns {Map<number, number>} Each pid's group; empty on Windows.
 * @throws {Error} As runPs.
 */
function readProcessGroups(options) {
  if (process.platform === 'win32') return new Map();
  return new Map(runPs(['-A', '-o', 'pid=,pgid='], 'the process groups', options).trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number)));
}

/**
 * When one process started: beside its pid, what tells it from a later process
 * the same number was handed to. The text compares only with another answer of
 * this function on the same machine, whatever the two readers' zone and language.
 * @param {number|string} pid - The pid to read.
 * @param {object} [options] - `env`, as runPs takes it, its zone and language aside.
 * @returns {string|null} Null when it is gone, and on Windows, as readProcessRow, and for a process
 *   that ended and whose parent has not collected it: nothing of it runs.
 * @throws {Error} As readProcessRow.
 */
function readProcessStart(pid, { env = process.env } = {}) {
  if (process.platform === 'linux') return readLinuxStart(pid);

  const text = readOnePs('state=,lstart=', pid, `the start of process ${pid}`, { env: { ...env, LC_ALL: 'C', TZ: 'UTC' } });
  if (text === null) return null;
  const [, state, start] = /^\s*(\S+)\s+(\S.*\S)\s*$/.exec(text) || [];
  if (start === undefined) throw new Error(`the start of process ${pid} could not be read: ps printed no time`);
  return state.startsWith('Z') ? null : start;
}

// readProcessStart from /proc, in clock ticks: the date ps works out of them can differ by a second between two reads.
function readLinuxStart(pid) {
  let stat;
  try {
    stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ESRCH') return null;
    throw error;
  }
  // The command's name, the one field that may hold a space, ends at the last bracket; the state is next, the start 19 after it
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return fields[0] === 'Z' ? null : fields[19];
}

/**
 * One snapshot of the whole machine, as rows.
 * @param {object} [options] - `env`, as runPs takes it.
 * @returns {Array<{pid: number, ppid: number, uid: number, command: string}>} No rows on Windows.
 * @throws {Error} As readProcessTableText.
 */
function readProcessTable(options) {
  return parseProcessTable(readProcessTableText(options));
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

/**
 * Whether the process that wrote a lock, a marker or a ports file is gone. No process outlives a start of
 * the computer, so the pid in a file from before the last one is a stranger's by now, alive or not.
 * @param {{ pid: number, startedAt: string }} owner - What the file says of its writer.
 * @returns {boolean}
 */
function isGone({ pid, startedAt }) {
  return Date.parse(startedAt) < Date.now() - os.uptime() * 1000 || !isAlive(pid);
}

function alivePids(pids) {
  return pids.filter(isAlive);
}

/**
 * Send one signal. A refusal is an answer, so it never stops a list: the process is gone
 * (ESRCH), or still alive and not ours (EPERM), which a wait for it sees.
 * @param {number} pid - The process.
 * @param {string} name - The signal.
 * @param {Function} [kill] - `(pid, signal)`, the sender; the default is `process.kill`.
 * @returns {boolean} Whether it was sent.
 */
function signalOne(pid, name, kill = process.kill) {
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
  for (const pid of pids) signalOne(pid, 'SIGKILL');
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
  for (const pid of pids) signalOne(pid, 'SIGTERM', kill);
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
    if (signalOne(pid, 'SIGKILL', kill)) forced.push(pid);
  }

  const left = await waitGone(doomed, grace, alive);
  return { forced, spared, left };
}

module.exports = {
  readProcessTable,
  readProcessTableText,
  readProcessRow,
  readProcessStart,
  readProcessGroups,
  parseProcessTable,
  descendantsOf,
  signalOne,
  endProcesses,
  killNow,
  isAlive,
  isGone,
  STOP_GRACE_MS,
};
