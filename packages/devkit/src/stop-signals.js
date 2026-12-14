/**
 * How a run is asked to stop, and what it answers. A supervisor (a process that
 * owns a child, a watcher or a loop it must unwind first) registers every signal
 * of STOP_SIGNALS for the one teardown: Ctrl+C (SIGINT), another program's stop
 * (SIGTERM), a closed terminal (SIGHUP). One with no listener ends this process
 * alone, and anything detached below it lives on. start-program.js passes a stop
 * on to a program; this file is how one is heard.
 * Stdlib plus its siblings: a vendored module pushes no dependency onto its hosts.
 */

const os = require('node:os');
const { settlesWithin } = require('./settles-within.js');
const { withoutGuards } = require('./guard.js');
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
 * Which of some processes of the ask still run, though their own parent may have gone, with
 * everything under each now, no helper among them. A pid another command has taken since is a stranger's.
 *
 * @param {Array<object>} asked - The table as the ask read it.
 * @param {number[]} pids - The processes, as they were then.
 * @param {Array<object>} now - The table now.
 * @returns {number[]} The pids.
 */
function survivorsOf(asked, pids, now) {
  const command = new Map(asked.map((row) => [row.pid, row.command]));
  const running = new Map(now.map((row) => [row.pid, row.command]));
  const same = pids.filter((pid) => running.has(pid) && running.get(pid) === command.get(pid));
  return withoutGuards([...new Set(same.flatMap((pid) => [pid, ...descendantsOf(now, pid)]))], now);
}

/**
 * What a stopped run still has running: everything under this process now, and what was
 * under it at the ask.
 *
 * @param {Array<object>} asked - The table as the ask read it.
 * @returns {number[]} The pids.
 */
function leftRunning(asked) {
  const now = tableForStop();
  const under = withoutGuards(descendantsOf(now, process.pid), now);
  return [...new Set([...survivorsOf(asked, descendantsOf(asked, process.pid), now), ...under])];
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
      // A closed terminal fails every line written from here on, and the teardown still has some to write
      if (signal === 'SIGHUP') [process.stdout, process.stderr].forEach((stream) => stream.on('error', () => {}));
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
 * @returns {{asked: Promise<object>, ask: function(): (object|null), throwIfAsked: function(): Promise<void>, unwind: function(Promise, function(): Promise<void>): Promise<void>, unhear: function(): void}}
 *   `asked` settles on the first ask, `{signal, rows, endNow}` as onStopAsk hands them, and `ask()` answers it, null before one.
 *   `throwIfAsked()` throws stopError's for an ask, one that came while a step blocked this process heard first: it stands
 *   ahead of a step that no stopped run starts.
 *   `unwind(step, takeDown)`, however the run ended, takes down what it booted. After an ask it then ends what is left running,
 *   gives the step the ask cut short a grace to settle, ends what that started, and takes down again what it went on to boot.
 *   `unhear()` does nothing after an ask: a late copy of the signal must not cut the command's own end short.
 */
function hearStop() {
  let ask = null;
  let settle;
  const asked = new Promise((resolve) => { settle = resolve; });
  const release = onStopAsk((signal, rows, endNow) => {
    ask = { signal, rows, endNow };
    settle(ask);
  });
  const unhear = () => {
    if (ask === null) release();
  };

  // Node has nothing to ask for a waiting signal by: its loop reads them in the poll phase alone, right ahead of the
  // immediates. A step that blocked in that phase meets one immediate before the next read, so the second is the one
  // that a whole read is certain to have come before.
  const throwIfAsked = async () => {
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    if (ask !== null) throw stopError(ask.signal);
  };

  const unwind = async (step, takeDown) => {
    await takeDown();
    if (ask !== null) {
      await endProcesses(leftRunning(ask.rows));
      await settlesWithin(step.catch(() => {}), STOP_GRACE_MS);
      await endProcesses(leftRunning(ask.rows));
      await takeDown();
    }
    unhear();
  };

  return { asked, ask: () => ask, throwIfAsked, unwind, unhear };
}

/**
 * hearStop for a command that runs until it is stopped, a dev server say: an ask ends what it
 * started, then the process, with the signal's code, whatever else holds it open.
 *
 * @param {function(): Promise<*>} [takeDown] - Ends what the command booted; it runs twice, as `unwind` says.
 * @returns {object} hearStop's.
 */
function exitOnStop(takeDown = async () => {}) {
  const stop = hearStop();
  stop.asked.then(async ({ signal }) => {
    await stop.unwind(Promise.resolve(), takeDown);
    process.exit(signalExitCode(signal));
  });
  return stop;
}

/**
 * What a stopped run throws to end the command: each step on the way up runs its
 * cleanup, and the CLI answers `exitCode` with nothing printed.
 *
 * @param {string} signal - The stop signal.
 * @returns {Error} `stopped` the signal, `exitCode` its code.
 */
function stopError(signal) {
  return Object.assign(new Error(`stopped by ${signal}`), { stopped: signal, exitCode: signalExitCode(signal) });
}

module.exports = { STOP_SIGNALS, signalExitCode, tableForStop, survivorsOf, onStopAsk, hearStop, exitOnStop, stopError };
