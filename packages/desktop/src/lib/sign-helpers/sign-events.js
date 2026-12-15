// Structured signing event log: JSONL lines appended to `<runner home>/omega-signing.log`
// (or `OMEGA_SIGN_LOG`), which `npx omega runner monitor` tails and pretty-prints on the box.
// JSONL so the monitor can time, color and pair sign-start / sign-done without parsing English.

const os      = require('os');
const path    = require('path');
const jetpack = require('fs-jetpack');

const runnerEnv = require('../../utils/runner-env.js');
const logger = require('../../build.js').logger('sign-events');

// `{ file, home }`, first match wins: `OMEGA_SIGN_LOG`; the box's runner home, named as `home`
// (`OMEGA_RUNNER_HOME`, else on Windows `%LOCALAPPDATA%\omega-runner`, the one file every
// signing job on the box writes and `runner monitor` reads with no args); the CI runner's
// tools directory; else `logs/signing.log` beside dev.log. `home` is null off the second step.
function resolveLogPath({ env = process.env } = {}) {
  if (env.OMEGA_SIGN_LOG) return { file: env.OMEGA_SIGN_LOG, home: null };
  const home = runnerEnv.boxRunnerHome({ env });
  if (home) return { file: path.join(home, 'omega-signing.log'), home };
  const ciRoot = env.RUNNER_TOOLSDIRECTORY
    || env.RUNNER_WORKSPACE
    || env.RUNNER_ROOT;
  if (ciRoot) {
    return { file: path.join(ciRoot, 'omega-signing.log'), home: null };
  }
  return { file: path.join(process.cwd(), 'logs', 'signing.log'), home: null };
}

// The path the monitor reads, written or not.
function getLogPath({ env } = {}) {
  return resolveLogPath({ env }).file;
}

// The path `emit` writes, or null. The rule sign-windows' runner.log tee follows: a test
// run pointed at a runner home that is not a scratch writes nowhere, since that file is
// the box's own record.
function writtenLogPath({ env } = {}) {
  const { file, home } = resolveLogPath({ env });
  return !home || runnerEnv.isTestSafeRunnerHome(home) ? file : null;
}

// `data` is written as it is, so a caller never puts its env object in it.
function emit(event, data, { env } = {}) {
  const logPath = writtenLogPath({ env });
  if (!logPath) return;
  const line = `${JSON.stringify({
    ts:    new Date().toISOString(),
    pid:   process.pid,
    host:  os.hostname(),
    event,
    ...data,
  })}\n`;
  try {
    // jetpack.append creates the parent directory when it is missing. The first
    // event of a job is often the first thing to touch the runner home, and a
    // dropped first line is a whole signing run with no trail.
    jetpack.append(logPath, line);
  } catch (e) {
    // If we can't write the event file, don't crash the sign: warn on the
    // framework logger so the GH Actions runner log still has the trace.
    logger.warn(`write failed: ${e.message}`);
  }
}

module.exports = {
  getLogPath,
  writtenLogPath,
  emit,
  resolveLogPath,
};
