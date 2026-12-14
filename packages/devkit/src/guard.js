/**
 * guardProgram(pid): a program this command started ends with it, however it ends.
 * One helper process (guard-process.js) holds a pipe from this command and the list
 * of what it started; the pipe closes when this command is gone, whatever ended it,
 * and the helper ends every listed program still running, with everything under it.
 * Windows has no process list to prove a program is the same one, so no helper starts there.
 * Stdlib plus its sibling: a vendored module pushes no dependency onto its hosts.
 */

const { spawn } = require('node:child_process');
const { readProcessStart } = require('./process-tree.js');

const GUARD_FILE = require.resolve('./guard-process.js');

// The helper's last argument: what names one in the process table, whichever copy of the file runs.
const GUARD_MARK = 'omega-guard';

// This command's one helper, null before its first program, and how many programs it has listed.
let guard = null;
let listed = 0;

/**
 * Whether a row of the process table is a helper, this command's or another's.
 * @param {{command: string}} row - From readProcessTable.
 * @returns {boolean}
 */
function isGuard({ command }) {
  return command.endsWith(`guard-process.js ${GUARD_MARK}`);
}

/**
 * Some processes with every helper left out: one ends by itself with its command.
 * @param {number[]} pids - The processes.
 * @param {Array<{pid: number, command: string}>} rows - The table they were read from.
 * @returns {number[]}
 */
function withoutGuards(pids, rows) {
  const guards = new Set(rows.filter(isGuard).map((row) => row.pid));
  return pids.filter((pid) => !guards.has(pid));
}

/**
 * Start this command's helper, once: ahead of a program, so the moment in which
 * a force end would leave that program unlisted is as short as it gets.
 */
function startGuard() {
  if (guard !== null || process.platform === 'win32') return;

  // A session of its own, so no signal of the terminal's or of this command's group reaches it.
  // Its env is what its `ps` is found by: a NODE_OPTIONS meant for this command is not its own.
  // Its stderr is this command's, which a clean end leaves at once, with nothing listed to end.
  guard = spawn(process.execPath, [GUARD_FILE, GUARD_MARK], {
    cwd: '/',
    env: { PATH: process.env.PATH },
    stdio: ['pipe', 'ignore', 'inherit'],
    detached: true,
  });
  const lost = (error) => console.error(`omega: the helper that ends this command's programs after a force end is gone (${error.message}); a stop still ends them.`);
  guard.on('error', lost);
  guard.stdin.on('error', lost);
  // Neither holds a finished command open
  guard.unref();
  guard.stdin.unref();
}

/**
 * End this command's helper once it has nothing listed, for a stopped command, which leaves
 * nothing behind when it exits. A program started after it starts another.
 * @returns {Promise<void>} Settles when it is gone.
 */
async function endGuard() {
  if (guard === null || listed > 0) return;
  const ending = guard;
  guard = null;
  if (ending.exitCode !== null || ending.signalCode !== null) return;
  ending.ref();
  await new Promise((resolve) => {
    ending.on('exit', resolve);
    ending.on('error', resolve);
    ending.stdin.end();
  });
}

/**
 * List a program this command started, with startGuard's helper, so a force end of this command ends it too.
 * @param {number} pid - The program, just started.
 * @returns {function(): void} Takes it off the list, once it has ended.
 */
function guardProgram(pid) {
  if (process.platform === 'win32') return () => {};

  let start;
  try {
    start = readProcessStart(pid);
  } catch (error) {
    console.error(`omega: ${error.message}\nomega: a force end of this command would leave that program running.`);
    return () => {};
  }
  // It has ended already
  if (start === null) return () => {};

  // The helper that lists it takes it off: none is ended while it has one listed
  const { stdin } = guard;
  listed += 1;
  stdin.write(`+ ${pid} ${start}\n`);
  return () => {
    listed -= 1;
    stdin.write(`- ${pid} ${start}\n`);
  };
}

module.exports = { guardProgram, startGuard, endGuard, isGuard, withoutGuards };
