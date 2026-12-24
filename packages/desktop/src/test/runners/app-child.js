/**
 * What every desktop app launch does with the Electron child it spawns: resolve
 * the binary, hand each kit event line it prints to the caller, pass its other
 * output through to stderr, end it with this process, and wait for its end.
 * `driveApp` is the whole of one `inApp` launch, under an idle budget.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const chalk = require('chalk').default;
const { isCI } = require('@omega.js/devkit/ci');
const { chromeArgs } = require('@omega.js/devkit/test/offline-args');
const { caseLimit } = require('@omega.js/devkit/test/app-engine');
const { emptyCores } = require('@omega.js/devkit/test/empty-cores');

// Every kit event line starts with it: workkit-core's EVENT_PREFIX, spelled here
// so an Electron process that requires this file (an e2e app) never loads the kit.
const EVENT_PREFIX = '__WORKKIT_TEST__';

const NO_ELECTRON_REASON = 'Electron is not installed in this project';

// The file every app loads before its first line, so its main process reaches this machine alone.
const CONNECT_TRAP = require.resolve('@omega.js/devkit/test/connect-trap-preload');

// How long a child gets to go down politely before SIGKILL.
const KILL_GRACE_MS = 2000;

// How many stderr lines a crashed child's report quotes.
const STDERR_TAIL = 20;

// How long a dead child's pipes get to deliver their last lines before its end counts.
const DRAIN_GRACE_MS = 1000;

// How long a launched app may print no case event before it is ended.
const DEFAULT_IDLE_MS = 60000;

/**
 * Where a project's test launches keep the app's data. Electron's own folder is named after
 * the app alone, so two projects' runs on one machine would wipe it under each other.
 * @param {string} projectRoot - The project the launch runs in.
 * @returns {string} The folder, gitignored; the boot adds ` (Testing)` to it.
 */
function testProfile(projectRoot) {
  return path.join(projectRoot, '.omega', 'test-profile');
}

/**
 * The Electron binary, resolved the way Node resolves from `root` (hoisted installs included).
 * @param {string} root - The project root.
 * @returns {string|null} The binary path, or null when Electron is not installed.
 */
function resolveElectron(root) {
  try {
    return require(require.resolve('electron', { paths: [root] }));
  } catch (e) {
    return null;
  }
}

/**
 * The args an Electron child launches with: a Linux CI runner gets `--no-sandbox`,
 * since Electron's SUID sandbox helper aborts where unprivileged user namespaces are restricted,
 * and macOS gets `--use-mock-keychain`, so `safeStorage` never asks the real keychain;
 * then the app's data folder when one is given; then devkit's `chromeArgs(env)`, the offline
 * switch on a normal run and none under `--extended`; then `-r` and the connect trap, for the
 * main process's own sockets, which reads the run's mode itself. Each is before the app folder,
 * or it is the app's to read.
 * @param {string} entry - The app directory Electron loads.
 * @param {{env?: object, platform?: string, profile?: string}} [options] - The environment and platform to read, and the app's data folder.
 * @returns {string[]} The args.
 */
function electronArgs(entry, { env = process.env, platform = process.platform, profile = null } = {}) {
  const sandbox = isCI(env) && platform === 'linux' ? ['--no-sandbox'] : [];
  const keychain = platform === 'darwin' ? ['--use-mock-keychain'] : [];
  const data = profile ? [`--user-data-dir=${profile}`] : [];
  return [...sandbox, ...keychain, ...data, ...chromeArgs(env), '-r', CONNECT_TRAP, entry];
}

/**
 * The environment every app child gets: `testing`, the one environment input,
 * and never `ELECTRON_RUN_AS_NODE`, which would make Electron a plain Node.
 * @param {object} [extra] - Variables over this process's.
 * @returns {object} The env.
 */
function appEnv(extra = {}) {
  const env = { ...process.env, OMEGA_ENVIRONMENT: 'testing', ...extra };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/**
 * Spawn an app child with piped output, ended when this process exits: a file
 * process the kit ends never leaves its app behind. A page of it that crashes is
 * reported at once (devkit's empty-cores.js).
 * @param {{bin: string, entry: string, cwd: string, env: object, profile?: string}} options - The binary, the app it loads, its cwd, env and data folder.
 * @returns {object} The child.
 */
function spawnApp({ bin, entry, cwd, env, profile }) {
  emptyCores();
  const child = spawn(bin, electronArgs(entry, { env, profile }), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const onExit = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  process.once('exit', onExit);
  child.once('exit', () => process.removeListener('exit', onExit));
  return child;
}

/**
 * Read a child's output: each kit event line on stdout is `onLine(line)`, every
 * other line, stdout and stderr alike, passes through to stderr (a suite's stdout
 * is its runner's); the last stderr lines are kept for a crash report.
 * @param {object} child - A spawned child with piped stdout and stderr.
 * @param {(line: string) => void} onLine - Called with each event line.
 * @returns {{tail: Function, detach: Function}} `tail()` is the last stderr lines; `detach()` stops reading.
 */
function readChildOutput(child, onLine) {
  let buffer = '';
  const stderrLines = [];

  function onStdout(chunk) {
    buffer += chunk.toString();
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (line.startsWith(EVENT_PREFIX)) onLine(line);
      else if (line.trim().length > 0) process.stderr.write(chalk.gray(`      ${line}\n`));
    }
  }

  function onStderr(chunk) {
    const lines = chunk.toString().split('\n').filter((line) => line.trim().length > 0);
    lines.forEach((line) => process.stderr.write(chalk.gray(`      [stderr] ${line}\n`)));
    stderrLines.push(...lines);
    stderrLines.splice(0, Math.max(0, stderrLines.length - STDERR_TAIL));
  }

  child.stdout.on('data', onStdout);
  child.stderr.on('data', onStderr);

  return {
    tail: () => stderrLines.join('\n'),
    detach() {
      child.stdout.removeListener('data', onStdout);
      child.stderr.removeListener('data', onStderr);
    },
  };
}

/**
 * Resolve once the child has exited and its pipes delivered their last lines
 * (bounded: a grandchild that inherited them can hold them open).
 * @param {object} child - A spawned child.
 * @returns {Promise<{code: number|null, signal: string|null}>} Rejects when the spawn itself fails.
 */
function childEnded(child) {
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.once('exit', (code, signal) => {
      const done = () => resolve({ code, signal });
      const grace = setTimeout(done, DRAIN_GRACE_MS);
      child.once('close', () => {
        clearTimeout(grace);
        done();
      });
    });
  });
}

/**
 * The error of a child that exited non-zero, quoting the tail of its stderr.
 * @param {string} label - What the child ran.
 * @param {{code: number|null, signal: string|null}} end - How it ended.
 * @param {string} tail - Its last stderr lines.
 * @returns {Error} The error.
 */
function exitError(label, { code, signal }, tail) {
  const how = signal ? `on ${signal}` : `with code ${code}`;
  return new Error(`the ${label} app exited ${how}${tail ? `:\n${tail}` : ''}`);
}

/**
 * End a child still running: polite first, then SIGKILL. The grace timer is
 * unref'd so it never holds the process open on its own.
 * @param {object} child - A spawned child.
 * @param {number} killGraceMs - How long the polite end gets.
 * @returns {void}
 */
function endChild(child, killGraceMs) {
  try { child.kill(); } catch (e) { /* already gone */ }
  const grace = setTimeout(() => {
    try { child.kill('SIGKILL'); } catch (e) { /* already gone */ }
  }, killGraceMs);
  if (typeof grace.unref === 'function') grace.unref();
}

/**
 * The last non-empty line of a booted project's runtime log: where a blocked boot got to.
 * @param {string} projectRoot - The project whose `logs/runtime.log` the app writes.
 * @returns {string} The line, or what stands in for it.
 */
function lastRuntimeLogLine(projectRoot) {
  let contents;
  try {
    contents = fs.readFileSync(path.join(projectRoot, 'logs', 'runtime.log'), 'utf8');
  } catch (_) {
    return '(no runtime.log)';
  }
  const lines = contents.split('\n').map((line) => line.trim()).filter(Boolean);
  return lines.length > 0 ? lines[lines.length - 1] : '(runtime.log is empty)';
}

/**
 * The `hint` of a launch run in <projectRoot>: an idle error names where the app got to.
 * @param {string} projectRoot - The launch's cwd, whose `logs/runtime.log` the app writes.
 * @returns {() => string} The hint.
 */
function runtimeLogHint(projectRoot) {
  return () => `last runtime.log line: "${lastRuntimeLogLine(projectRoot)}"`;
}

/**
 * The id an event line reports, or null for a line that is no event object.
 * @param {string} line - A line starting with EVENT_PREFIX.
 * @returns {string|null}
 */
function reportedId(line) {
  try {
    const event = JSON.parse(line.slice(EVENT_PREFIX.length));
    return event !== null && typeof event === 'object' ? event.id ?? null : null;
  } catch {
    return null;
  }
}

/**
 * Launch one app and hand `onLine` each event line it prints, until it ends.
 * Every event line rearms the idle budget. A whole budget of silence ends the
 * child: with one of `cases` still unreported it rejects, naming `hint()` when
 * given; with every case reported it resolves on one gray line, since the silence
 * fails nothing. A non-zero exit rejects quoting the child's last stderr lines;
 * a clean exit resolves.
 * @param {{bin: string, entry: string, cwd: string, env: object, onLine: Function, label: string, cases: Array<{id: string}>, idleMs?: number, hint?: Function, profile?: string}} options
 * @returns {Promise<void>}
 */
function driveApp({ bin, entry, cwd, env, onLine, label, cases, idleMs = DEFAULT_IDLE_MS, hint = null, profile }) {
  return new Promise((resolve, reject) => {
    const child = spawnApp({ bin, entry, cwd, env, profile });
    const reported = new Set();
    let timer = null;
    let settled = false;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      output.detach();
      fn(value);
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        endChild(child, KILL_GRACE_MS);
        if (cases.every(({ id }) => reported.has(id))) {
          process.stderr.write(chalk.gray(`      the ${label} app went idle after its last report; ending it\n`));
          settle(resolve);
          return;
        }
        const where = hint ? `; ${hint()}` : '';
        settle(reject, new Error(`the ${label} app printed no case event for ${Math.round(idleMs / 1000)}s${where}`));
      }, idleMs);
    };
    const output = readChildOutput(child, (line) => {
      arm();
      reported.add(reportedId(line));
      onLine(line);
    });
    child.once('exit', () => clearTimeout(timer));
    childEnded(child).then((end) => {
      if (end.code !== 0) settle(reject, exitError(label, end, output.tail()));
      else settle(resolve);
    }, (error) => settle(reject, error));
    arm();
  });
}

/**
 * The idle budget of one launch: OMEGA_TEST_BOOT_TIMEOUT_MS when set, else 60s,
 * on top of the longest case limit (the app's default for a case that states none),
 * since the app prints nothing while it starts and while its first case runs.
 * @param {Array<{timeout?: number}>} [cases] - The cases the launch runs.
 * @param {object} [options] - `env`, the environment that names the budget (default: process.env).
 * @returns {number} Milliseconds.
 */
function idleBudget(cases = [], { env = process.env } = {}) {
  const override = Number(env.OMEGA_TEST_BOOT_TIMEOUT_MS);
  const base = Number.isFinite(override) && override > 0 ? override : DEFAULT_IDLE_MS;
  return base + Math.max(0, ...cases.map(caseLimit));
}

module.exports = {
  EVENT_PREFIX, NO_ELECTRON_REASON, KILL_GRACE_MS, resolveElectron, testProfile, electronArgs, appEnv, spawnApp, readChildOutput, childEnded, exitError, endChild, lastRuntimeLogLine, runtimeLogHint, driveApp, idleBudget,
};
