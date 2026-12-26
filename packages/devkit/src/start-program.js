/**
 * startProgram(command, args, options): the one way an omega command starts a program
 * that runs for longer than a read: a target's command, npm, gulp, firebase, a listener.
 * A stop ends everything under it and answers the signal's code, a publish step it
 * finds sending goes on to its end (`finishes`), and guard.js ends it with a command
 * that ended by force. runProgram is the same for one shell line, throwing on a failure.
 * Stdlib plus its siblings: a vendored module pushes no dependency onto its hosts.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
// The module, not its `spawn`: a suite stands in for it at call time
const childProcess = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { settlesWithin } = require('./settles-within.js');
const { guardProgram, startGuard, endGuard, isGuard } = require('./guard.js');
const { readProcessGroups, descendantsOf, signalOne, endProcesses, isAlive, STOP_GRACE_MS } = require('./process-tree.js');
const { signalExitCode, tableForStop, survivorsOf, hearStop, stopError } = require('./stop-signals.js');

// How long a program gets to end on the first ask: the emulator's teardown, its ports checked, fits in it.
const STOP_LIMIT_MS = 20000;

// How often a stopped program's exit looks whether the commands below it have ended.
const GUARD_POLL_MS = 100;

// How long a stopped program's output stays open past its exit and the end of what it left: what it wrote is read by then.
const PIPE_GRACE_MS = 1000;

// How long a command gets for its own cleanup after its one program was stopped, when something holds it open.
const CLEANUP_LIMIT_MS = 5000;

// Names a file to every process under a publish step: it stands once the step's command was asked to stop.
const STOP_NOTE_ENV = 'OMEGA_STOP_NOTE';

/**
 * Whether the publish step this process runs under was asked to stop: one that builds
 * first asks it before it sends anything.
 * @param {object} [options]
 * @param {object} [options.env] - The environment the step was started in (default: process.env).
 * @returns {boolean}
 */
function askedToStop({ env = process.env } = {}) {
  return Boolean(env[STOP_NOTE_ENV]) && fs.existsSync(env[STOP_NOTE_ENV]);
}

// Whether a program has exited, so its pid may name a stranger: nothing signals it, or its group, from then on.
const hasExited = (child) => child.exitCode !== null || child.signalCode !== null;

// The omega commands of a table, each by the helper it started: they pass a stop on and end their own programs.
const commandsIn = (rows) => new Map(rows.filter(isGuard).map(({ pid: helper, ppid }) => [ppid, helper]));

// A SIGINT whatever the ask was, as a terminal sends: the kit's script shell ends its run on no other.
const interrupt = (pid) => signalOne(pid, 'SIGINT');

/**
 * Pass a stop on, by one walk down from the program: each omega command hears it once, whatever its group, and
 * passes it on itself, so the walk stops there; a plain program hears it in the asked program's group alone, since
 * one that left that group is whoever put it there's to end. A Ctrl+C typed at the terminal has reached this
 * command's own group by itself, so there only what is outside it is sent one.
 * @param {object} child - The program.
 * @param {{signal: string, rows: Array<object>}} ask - The stop, and the process table read at it.
 * @param {boolean} leads - Whether the program leads a group of its own.
 * @returns {{asked: Set<number>, strays: number[]}} Every process the stop has reached, and what stands in the
 *   program's own group with no parent left to lead to it.
 */
function passStop(child, { signal, rows }, leads) {
  const asked = new Set();
  if (hasExited(child)) return { asked, strays: [] };

  let groups = new Map();
  try {
    groups = readProcessGroups();
  } catch (error) {
    console.error(`omega: ${error.message}`);
  }
  const own = groups.get(process.pid);
  const group = leads ? child.pid : own;
  const onTerminal = (pid) => Boolean(process.stdin.isTTY) && own !== undefined && groups.get(pid) === own;
  const commands = commandsIn(rows);

  const walk = (pid, below) => {
    // Below a command on this terminal, which takes the SIGINT it was sent for a typed one: its own group is told here
    if (below && !onTerminal(pid)) return;
    if (pid === child.pid || commands.has(pid) || (group !== undefined && groups.get(pid) === group)) {
      asked.add(pid);
      if (signal !== 'SIGINT' || !onTerminal(pid)) interrupt(pid);
    }
    if (commands.has(pid) && !onTerminal(pid)) return;
    rows.filter((row) => row.ppid === pid).forEach((row) => walk(row.pid, below || commands.has(pid)));
  };
  walk(child.pid, false);

  const under = new Set([child.pid, ...descendantsOf(rows, child.pid)]);
  const strays = leads ? rows.filter(({ pid }) => groups.get(pid) === group && !under.has(pid)).map(({ pid }) => pid) : [];
  const reached = new Set(strays.flatMap((pid) => descendantsOf(rows, pid)));
  strays.filter((pid) => !reached.has(pid)).forEach((pid) => walk(pid, false));
  return { asked, strays };
}

/**
 * The omega commands at or under some processes now, none below another, which is that one's to ask. One the stop
 * has not reached started its helper only after the table was read at the ask, and is asked here.
 * @param {Array<object>} rows - The process table now.
 * @param {number[]} roots - Where to look from.
 * @param {Set<number>} asked - passStop's, added to.
 * @returns {number[]} Their helpers.
 */
function commandsFrom(rows, roots, asked) {
  const commands = commandsIn(rows);
  const find = (pid) => (commands.has(pid) ? [pid] : rows.filter((row) => row.ppid === pid).flatMap((row) => find(row.pid)));
  const found = [...new Set(roots.flatMap(find))];
  found.filter((pid) => !asked.has(pid)).forEach((pid) => {
    asked.add(pid);
    interrupt(pid);
  });
  return found.map((pid) => commands.get(pid));
}

/**
 * End a program the first ask did not end in its time, with everything under it. A command below
 * ends its own programs, or lets one finish, by this same rule, so it is waited for.
 * @param {object} child - The program, asked to stop.
 * @param {Promise<*>} exited - Settles at its exit.
 * @param {Set<number>} asked - passStop's, added to.
 * @param {number} limit - Its time, in ms.
 */
async function endInTime(child, exited, asked, limit) {
  while (!await settlesWithin(exited, limit)) {
    if (hasExited(child)) continue;
    const rows = tableForStop();
    if (commandsFrom(rows, [child.pid], asked).length > 0) continue;
    await endProcesses([child.pid, ...descendantsOf(rows, child.pid)], { mayForce: (pid) => pid !== child.pid || !hasExited(child) });
  }
}

/**
 * End what a stopped program that has exited left running, once each command among it has ended its own.
 * One can hold the program's output open for good, and one whose own parent had gone by the ask is out
 * of reach, so a pipe still open after that is closed here.
 * @param {object} child - The program, exited.
 * @param {Array<object>} rows - The process table read at the ask.
 * @param {Promise<*>} ended - Settles once its output has closed too.
 * @param {{asked: Set<number>, strays: number[]}} passed - passStop's: a publish step and an ordered teardown asked nobody.
 */
async function endLeft(child, rows, ended, { asked, strays }) {
  const were = [child.pid, ...strays].flatMap((pid) => descendantsOf(rows, pid)).concat(strays);
  // A command that has gone may still have its helper ending what it left
  let helpers = [...commandsIn(rows)].filter(([pid]) => asked.has(pid)).map(([, helper]) => helper);
  let left;
  do {
    while (helpers.some(isAlive)) await delay(GUARD_POLL_MS);
    const now = tableForStop();
    left = survivorsOf(rows, were, now);
    const tops = now.filter((row) => left.includes(row.pid) && !left.includes(row.ppid)).map((row) => row.pid);
    helpers = commandsFrom(now, tops, asked);
  } while (helpers.length > 0);

  await endProcesses(left);
  if (!await settlesWithin(ended, PIPE_GRACE_MS)) [child.stdin, child.stdout, child.stderr].forEach((stream) => stream?.destroy());
}

// The programs this command started that have not ended.
let running = 0;

/**
 * End a stopped command that something else still holds open, its other programs ended and its
 * cleanup given its time: a dev server's watchers would keep it up for good.
 * @param {number} code - The stop's exit code.
 */
function exitInTime(code) {
  setTimeout(() => (running === 0 ? process.exit(code) : exitInTime(code)), CLEANUP_LIMIT_MS).unref();
}

/**
 * Start a program and answer for its end, whatever ends this command.
 * @param {string} command - The executable, or the line with `shell: true`.
 * @param {string[]} args - Its arguments.
 * @param {object} [options] - spawn's own, and: `stop`, the hearStop of a run it is one step of; `ownGroup`, a group of its
 *   own, only where its input is closed, since one that asks a question stays in this command's; `finishes`, a publish step,
 *   which a stop lets go on and a second ends, in a session no Ctrl+C reaches (on Windows it stays on the console, where one
 *   does, and a second stop ends the step alone, not what is under it); `endWith`, the run's own ordered teardown of it, which
 *   a stop runs in place of the Ctrl+C; `signal`, whose abort ends it as a stop does, only sooner, while this command goes on.
 * @returns {{child: object, closed: Promise<{code: number, stopped: string|null}>}} `closed` is its exit code (the signal's
 *   once a stop ended it) and the stop it heard; it rejects when it could not start, and with an abort's reason once it is gone.
 */
function startProgram(command, args, { stop = null, ownGroup = false, finishes = false, endWith = null, signal = null, ...spawnOptions } = {}) {
  signal?.throwIfAborted();
  const run = stop || hearStop();
  startGuard();

  const env = spawnOptions.env || process.env;
  const note = finishes ? env[STOP_NOTE_ENV] || path.join(os.tmpdir(), `omega-stop-${randomUUID()}`) : null;
  const leads = (ownGroup || finishes) && process.platform !== 'win32';
  const child = childProcess.spawn(command, args, {
    ...spawnOptions,
    ...(note === null ? {} : { env: { ...env, [STOP_NOTE_ENV]: note } }),
    detached: leads,
  });
  running += 1;
  const release = child.pid === undefined ? () => {} : guardProgram(child.pid);

  const ended = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, endedBy) => resolve(code === null ? signalExitCode(endedBy) : code));
  });
  // One that never started has no exit to wait for
  const exited = new Promise((resolve) => (child.pid === undefined ? resolve() : child.on('exit', resolve)));

  let over = false;
  let stopped = null;
  let cleared = null;
  const clear = async (ask, limit) => {
    let teardown = null;
    let passed = { asked: new Set(), strays: [] };
    if (finishes) {
      fs.writeFileSync(note, '');
      // At the exit, which a second ask comes to at once; a note handed down is its own command's to remove
      if (env[STOP_NOTE_ENV] === undefined) process.once('exit', () => fs.rmSync(note, { force: true }));
      console.error('omega: finishing the publish step under way, then stopping. A second stop ends it at once.');
    } else if (endWith !== null) {
      teardown = endWith();
    } else {
      passed = passStop(child, ask, leads);
      endInTime(child, exited, passed.asked, limit);
    }
    await exited;
    try {
      await teardown;
    } finally {
      await endLeft(child, ask.rows, ended.catch(() => {}), passed);
    }
  };
  // One end, whichever asks first: a stop that comes during an abort's finds the program asked already
  const end = (ask, limit) => {
    cleared ??= clear(ask, limit);
    // `closed` hears of it
    cleared.catch(() => {});
  };
  run.asked.then((ask) => {
    if (over) return;
    stopped = ask.signal;
    end(ask, STOP_LIMIT_MS);
  });
  // No Ctrl+C reached the program with an abort, so it is asked whatever terminal it is on
  const giveUp = () => end({ signal: 'SIGTERM', rows: tableForStop() }, STOP_GRACE_MS);
  signal?.addEventListener('abort', giveUp);

  const closed = (async () => {
    try {
      const code = await ended;
      await cleared;
      if (stopped !== null) return { code: finishes ? code : signalExitCode(stopped), stopped };
      if (cleared !== null) throw signal.reason;
      return { code, stopped };
    } finally {
      over = true;
      signal?.removeEventListener('abort', giveUp);
      running -= 1;
      release();
      if (stopped !== null) await endGuard();
      // After a stop it still hears: a late copy of the signal must not cut the command's cleanup short
      if (stop === null && stopped === null) run.unhear();
      else if (stop === null) exitInTime(signalExitCode(stopped));
    }
  })();

  return { child, closed };
}

/**
 * Throw for a program that did not end well: the stop it heard, else its exit code.
 * @param {string} what - The command, as the message names it.
 * @param {{code: number, stopped: string|null}} end - What `closed` answered.
 * @throws {Error} stopError's for a stop, `finished` telling a publish step that got to its end; for a failure, `exitCode` on it.
 */
function assertEnded(what, { code, stopped }) {
  if (stopped !== null) throw Object.assign(stopError(stopped), { finished: code === 0 });
  if (code !== 0) throw Object.assign(new Error(`Command failed: ${what} (exit ${code})`), { exitCode: code });
}

/**
 * Run one shell line to its end, its streams this command's unless `stdio` says otherwise.
 * @param {string} line - The line, for the host's shell.
 * @param {object} [options] - As startProgram takes them.
 * @returns {Promise<string>} What it printed on a piped stdout.
 * @throws {Error} As assertEnded, its message what a failed line printed on a piped stderr; or the error of one that could not be started.
 */
async function runProgram(line, options = {}) {
  const { child, closed } = startProgram(line, [], { stdio: 'inherit', ...options, shell: true });
  const printed = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name]?.on('data', (data) => { printed[name] += data; });

  const end = await closed;
  if (end.stopped === null && end.code !== 0 && printed.stderr) throw Object.assign(new Error(printed.stderr), { exitCode: end.code });
  assertEnded(line, end);
  return printed.stdout;
}

module.exports = { startProgram, runProgram, assertEnded, askedToStop };
