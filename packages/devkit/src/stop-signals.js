/**
 * How a run is asked to stop, and what it answers. A supervisor (a process that
 * owns a child, a watcher or a loop it must unwind first) registers every signal
 * of STOP_SIGNALS for the one teardown: Ctrl+C (SIGINT), another program's stop
 * (SIGTERM), a closed terminal (SIGHUP). One with no listener ends this process
 * alone, and anything detached below it lives on.
 * Stdlib plus its siblings: a vendored module pushes no dependency onto its hosts.
 */

const os = require('node:os');
const { settlesWithin } = require('./settles-within.js');
const { readProcessTable, descendantsOf, endProcesses, killNow, STOP_GRACE_MS } = require('./process-tree.js');

/**
 * Every way a run is asked to stop.
 *
 * @type {string[]}
 */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

// npm sends each signal to the script more than once, so a copy within this window is the same ask.
const SAME_ASK_MS = 250;

/**
 * The exit code of a run a signal ended, as a shell reads one.
 *
 * @param {string} signal - The signal's name.
 * @returns {number} 128 plus its number.
 */
function signalExitCode(signal) {
  return 128 + os.constants.signals[signal];
}

/**
 * The process table for a stop, which goes on without one: a failed read is
 * said on stderr and answers no rows.
 *
 * @returns {Array<object>} readProcessTable's rows.
 */
function tableForStop() {
  try {
    return readProcessTable();
  } catch (error) {
    console.error(`omega: ${error.message}\nomega: what this run started may be left running.`);
    return [];
  }
}

/**
 * What a stopped run still has running: everything under this process now, and
 * each process that was under it at the ask and still runs the same command,
 * though its own parent has gone. A pid another command has taken since is a stranger's.
 *
 * @param {Array<object>} asked - The table as the ask read it.
 * @returns {number[]} The pids.
 */
function leftRunning(asked) {
  const now = tableForStop();
  const command = new Map(asked.map((row) => [row.pid, row.command]));
  const before = descendantsOf(asked, process.pid).filter((pid) => now.some((row) => row.pid === pid && row.command === command.get(pid)));
  return [...new Set([...before, ...descendantsOf(now, process.pid)])];
}

/**
 * Hear every stop signal of one run: the first ask starts its teardown, and a
 * second ends this process and everything under it at once.
 *
 * @param {function(string, Array<object>, function(): void): void} first - Handed the first ask's
 *   signal, once, the process table read then, while every tree is still linked (no rows when it
 *   could not be read), and the second ask's own ending, for a teardown that gives up waiting.
 * @returns {function(): void} Stops listening.
 */
function onStopAsk(first) {
  let rows = null;
  let askedAt = null;
  const endNow = (signal) => {
    killNow(leftRunning(rows));
    process.exit(signalExitCode(signal));
  };
  const hear = (signal) => {
    if (rows === null) {
      rows = tableForStop();
      first(signal, rows, () => endNow(signal));
      // The window opens once this handler is done: a busy machine can hold it longer than the window, with the copy waiting behind it
      setImmediate(() => { askedAt = Date.now(); });
    } else if (askedAt !== null && Date.now() - askedAt > SAME_ASK_MS) {
      endNow(signal);
    }
  };
  STOP_SIGNALS.forEach((signal) => process.on(signal, hear));
  return () => STOP_SIGNALS.forEach((signal) => process.removeListener(signal, hear));
}

/**
 * One stop, heard from here until `unhear`, for a run of several steps.
 *
 * @returns {{asked: Promise<object>, ask: function(): (object|null), endStep: function(Promise): Promise<void>, unhear: function(): void}}
 *   `asked` settles on the first ask, `{signal, rows, endNow}` as onStopAsk hands them, and `ask()` answers it, null before one.
 *   `endStep(step)`, after an ask, ends what is left running, gives the step the ask cut short a grace to settle, and ends what it started in it.
 */
function hearStop() {
  let ask = null;
  let settle;
  const asked = new Promise((resolve) => { settle = resolve; });
  const unhear = onStopAsk((signal, rows, endNow) => {
    ask = { signal, rows, endNow };
    settle(ask);
  });

  const endStep = async (step) => {
    await endProcesses(leftRunning(ask.rows));
    await settlesWithin(step.catch(() => {}), STOP_GRACE_MS);
    await endProcesses(leftRunning(ask.rows));
  };

  return { asked, ask: () => ask, endStep, unhear };
}

/**
 * Pass a stop on to a child this process waits for, as a terminal does a Ctrl+C
 * whatever the ask was: a SIGINT to the child's whole group, since a plain shell
 * passes no signal to the command it waits for, and the kit's script shell
 * leaves its run going on any other.
 *
 * @param {import('child_process').ChildProcess} child - The child, just started, leading its
 *   own group off Windows (`detached`), so a terminal's own Ctrl+C reaches it through here alone.
 * @param {object} [run] - The hearStop of a run this child is one step of; its own, for a child alone.
 * @returns {function(): Promise<string|null>} Called once the child has closed: ends what a
 *   stopped child left running, and answers the stop signal, null for none.
 */
function passStopTo(child, run = null) {
  const stop = run || hearStop();
  let stopped = null;
  let closed = false;
  stop.asked.then(({ signal }) => {
    if (closed) return;
    stopped = signal;
    try {
      process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGINT');
    } catch {
      // The child had ended, and its close is on the way
    }
  });
  return async () => {
    closed = true;
    if (stopped !== null) {
      const { rows } = stop.ask();
      const under = descendantsOf(rows, child.pid);
      await endProcesses(leftRunning(rows).filter((pid) => under.includes(pid)));
    }
    if (run === null) stop.unhear();
    return stopped;
  };
}

module.exports = { STOP_SIGNALS, signalExitCode, onStopAsk, hearStop, passStopTo };
