// attachLogFile(filePath, { env, attachInCI, append }): tee this process' stdout and stderr
// to a log file, ANSI-stripped. `env` is what the CI check reads (the test seam); a CI run is
// skipped unless `attachInCI`; the file opens truncated unless `append` (a log several
// processes write). Writes are SYNCHRONOUS: a stream's buffer dies with a crash, taking the
// lines that describe it.
// Attaches stack and detach newest first. A harness that runs a verb takes `mark()` and calls
// the restore it returns, never a blind `detach()`. The default export is one process-wide
// tee, `createTee()` an independent one, `createChildLog()` the sink for a spawned child.

// Libraries
const fs = require('fs');
const path = require('path');
const Logger = require('./logger');
const { isCI } = require('./ci');

// Variables
const logger = new Logger('attach-log-file');
const ANSI_PATTERN = /\x1B\[[0-9;]*[a-zA-Z]/g;
// The line attach() opens every log with: when the run started, and the process that writes it
const HEADER_PATTERN = /^# omega log - (\S+) - pid=(\d+)$/;
const NOOP_DETACH = function () {};

function stripAnsi(value) {
  return String(value).replace(ANSI_PATTERN, '');
}

/**
 * Read the line a log opens with.
 * @param {string} line - One line of a log
 * @returns {{ startedAt: string, pid: number }|null} The start as an ISO time and the process, or null for any other line
 */
function readLogHeader(line) {
  const header = HEADER_PATTERN.exec(line.trim());
  return header && { startedAt: header[1], pid: Number(header[2]) };
}

// Factory — each call returns an independent tee with its own closure state.
function createTee() {
  // One entry per live attach on this tee, oldest first. A layer restores the writers it
  // captured, so detaching in LIFO order (the only order a nested run produces) unwinds
  // the patches exactly as they went on.
  const layers = [];
  let warned = false;

  function attach(filePath, options) {
    const env = (options && options.env) || process.env;
    const attachInCI = Boolean(options && options.attachInCI);

    if (!filePath || (isCI(env) && !attachInCI)) { return NOOP_DETACH; }

    const abs = path.resolve(filePath);

    // Already teeing this exact file, so do not patch a second time (that would write every
    // line twice, and reopen the file truncated under the live layer).
    const live = layers.find((layer) => layer.path === abs);
    if (live) { return live.detach; }

    let fd;
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fd = fs.openSync(abs, options && options.append ? 'a' : 'w');
      fs.writeSync(fd, `# omega log - ${new Date().toISOString()} - pid=${process.pid}\n`);
    } catch (e) {
      // A log file we cannot open is a lost log, never a lost process — the tee exists to
      // observe the run, so it declines and the run continues untouched.
      if (!warned) {
        warned = true;
        logger.warn(`Could not open log file ${abs} — continuing without one (${e.message})`);
      }
      return NOOP_DETACH;
    }

    // Whatever is installed right now, captured by reference so detach restores it exactly.
    const priorStdoutWrite = process.stdout.write;
    const priorStderrWrite = process.stderr.write;

    function writeToFile(chunk) {
      try {
        fs.writeSync(fd, stripAnsi(chunk));
      } catch (e) {
        // A broken log sink never breaks the writer it wraps.
      }
    }

    process.stdout.write = function (chunk, ...rest) {
      writeToFile(chunk);
      return priorStdoutWrite.call(process.stdout, chunk, ...rest);
    };
    process.stderr.write = function (chunk, ...rest) {
      writeToFile(chunk);
      return priorStderrWrite.call(process.stderr, chunk, ...rest);
    };

    function closeFd() {
      try {
        fs.closeSync(fd);
      } catch (e) {
        // Already closed, or the process is tearing down.
      }
    }

    // The fd outlives a crash otherwise — the writes already landed, this is the handle.
    process.on('exit', closeFd);

    let detached = false;
    function detach() {
      if (detached) { return; }
      detached = true;

      process.stdout.write = priorStdoutWrite;
      process.stderr.write = priorStderrWrite;
      process.off('exit', closeFd);
      closeFd();

      const index = layers.indexOf(layer);
      if (index !== -1) { layers.splice(index, 1); }
    }

    const layer = { path: abs, detach };
    layers.push(layer);

    return detach;
  }

  // A harness around a verb restores to the mark instead of popping blind: a run can
  // push one layer, several, or none, and only what it pushed comes off, newest first.
  function mark() {
    const kept = layers.slice();
    return function restore() {
      for (const layer of layers.slice().reverse()) {
        if (!kept.includes(layer)) { layer.detach(); }
      }
    };
  }

  return {
    attach,
    mark,
    detach: () => {
      const newest = layers[layers.length - 1];
      if (newest) { newest.detach(); }
    },
  };
}

/**
 * The sink for a SPAWNED child's output, which never passes through the writers
 * the tee patches: the caller hands each piped buffer here. A child can stay up
 * for days, so another process may ask for a fresh log mid-run by touching
 * `resetPath`. Best-effort: a broken sink warns once and never breaks the child.
 * @param {object} options
 * @param {string} options.logPath - File the child's output lands in (truncated on open)
 * @param {string} [options.resetPath] - Sentinel another process touches to request a fresh log
 * @param {number} [options.pollMs=500] - Sentinel poll interval
 * @returns {{ path: string, write: Function, roll: Function, close: Function }}
 */
function createChildLog(options) {
  const logPath = path.resolve(options.logPath);
  const resetPath = options.resetPath ? path.resolve(options.resetPath) : null;
  const pollMs = options.pollMs || 500;

  let fd = null;
  let openError = null;
  let warned = false;

  function removeSentinel() {
    if (!resetPath) { return; }
    try {
      fs.unlinkSync(resetPath);
    } catch (e) {
      // Not there — the normal case.
    }
  }

  function closeFd() {
    if (fd === null) { return; }
    try {
      fs.closeSync(fd);
    } catch (e) {
      // Already closed, or the process is tearing down.
    }
    fd = null;
  }

  // Reopen with 'w' rather than truncating in place: an external truncate leaves
  // the writer's offset where it was, so the file comes back sparse.
  function roll() {
    closeFd();
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fd = fs.openSync(logPath, 'w');
      openError = null;
    } catch (e) {
      // A log we cannot open is a lost log, never a lost process — but a
      // SILENT one is a run whose output nobody knows went nowhere, so the
      // first dropped write says so (once), same as the tee's own warn.
      fd = null;
      openError = e;
    }
  }

  function write(chunk) {
    if (fd === null) {
      if (openError && !warned) {
        warned = true;
        logger.warn(`Could not open log file ${logPath} — child output is not being recorded (${openError.message})`);
      }
      return;
    }
    try {
      fs.writeSync(fd, stripAnsi(chunk));
    } catch (e) {
      // A broken log sink never breaks the stream it mirrors.
    }
  }

  roll();

  // A sentinel a crashed run left behind would roll the fresh log on the first poll.
  removeSentinel();

  const timer = resetPath ? setInterval(() => {
    if (!fs.existsSync(resetPath)) { return; }
    roll();
    removeSentinel();
  }, pollMs) : null;

  function close() {
    if (timer) { clearInterval(timer); }
    closeFd();
    removeSentinel();
  }

  return { path: logPath, write, roll, close };
}

// Process-wide singleton — the production entry point.
const singleton = createTee();

function attachLogFile(filePath, options) {
  return singleton.attach(filePath, options);
}

module.exports = attachLogFile;
module.exports.detach         = singleton.detach;
module.exports.mark           = singleton.mark;
module.exports.stripAnsi      = stripAnsi;
module.exports.readLogHeader  = readLogHeader;
module.exports.createTee      = createTee;
module.exports.createChildLog = createChildLog;
