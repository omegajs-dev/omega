/**
 * secondLaunch: a Node helper, as backend's `emulator()` is. It launches the
 * app this run built as a user would (no harness), and once the primary prints
 * `afterLine`, launches it again; `env` joins both launches' environment. It
 * answers each process that exited on its own, in exit order, as
 * `{ role: 'primary'|'duplicate', code, signal }`; one still running at the budget
 * is ended and left out. With no app to launch (no Electron) it throws `missingApp()`,
 * which the door's words turn into a skip. Called in a suite's `before`:
 *
 *   before(async () => { exits = await secondLaunch({ afterLine: 'ready', env: {} }); });
 */

const { readRunFacts } = require('@omega.js/devkit/test/run-facts');
const { missingApp } = require('@omega.js/devkit/test/missing-app');
const {
  KILL_GRACE_MS, testProfile, appEnv, spawnApp, readChildOutput, childEnded, endChild, idleBudget, lastRuntimeLogLine,
} = require('./runners/app-child.js');

/**
 * Launch the built app twice and answer the launches' exits.
 * @param {{afterLine: string, env?: object}} options - The primary's line the duplicate waits for, and env for both.
 * @returns {Promise<Array<{role: string, code: number|null, signal: string|null}>>}
 * @throws {Error} When the run's build failed, it has no app to launch, or the primary never prints `afterLine`.
 */
async function secondLaunch({ afterLine, env = {} }) {
  const { boot } = readRunFacts();
  if (boot.error) throw new Error(boot.error);
  if (boot.skip) throw missingApp(boot.skip);
  const timeoutMs = idleBudget();
  const childEnv = appEnv({ OMEGA_TEST_HEADLESS: '1', NODE_ENV: process.env.NODE_ENV || 'test', ...env });
  const exits = [];
  const launched = [];

  const launch = (role, launchEnv) => {
    const child = spawnApp({
      bin: boot.bin, entry: boot.appRoot, cwd: boot.projectRoot, env: launchEnv, profile: testProfile(boot.projectRoot),
    });
    const record = { role, child, stopped: false };
    readChildOutput(child, () => {});
    child.once('exit', (code, signal) => {
      if (!record.stopped) exits.push({ role, code, signal });
    });
    record.ended = childEnded(child).catch(() => {});
    launched.push(record);
    return record;
  };

  const primary = launch('primary', childEnv);
  const ready = await printedWithin(primary.child, afterLine, timeoutMs);
  if (ready) {
    // The duplicate keeps the testing userData the primary holds its lock in.
    launch('duplicate', { ...childEnv, OMEGA_TEST_KEEP_USERDATA: '1' });
    await endedWithin(launched.map((record) => record.ended), timeoutMs);
  }

  for (const record of launched) {
    if (record.child.exitCode !== null || record.child.signalCode !== null) continue;
    record.stopped = true;
    endChild(record.child, KILL_GRACE_MS);
  }
  await Promise.all(launched.map((record) => record.ended));

  if (!ready) {
    throw new Error(`secondLaunch: the primary launch never printed "${afterLine}"; last runtime.log line: "${lastRuntimeLogLine(boot.projectRoot)}"`);
  }
  return exits;
}

// True once the child prints a stdout line holding `text`; false when it exits or the time runs out first.
function printedWithin(child, text, timeoutMs) {
  return new Promise((resolve) => {
    let buffer = '';
    const done = (found) => {
      clearTimeout(timer);
      child.stdout.removeListener('data', onData);
      child.removeListener('exit', onExit);
      resolve(found);
    };
    const onData = (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();
      if (lines.some((line) => line.includes(text))) done(true);
    };
    const onExit = () => done(false);
    const timer = setTimeout(() => done(false), timeoutMs);
    child.stdout.on('data', onData);
    child.once('exit', onExit);
  });
}

// Resolves when every promise has settled or the time runs out, whichever comes first.
function endedWithin(promises, timeoutMs) {
  let timer = null;
  const limit = new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); });
  return Promise.race([Promise.all(promises), limit]).finally(() => clearTimeout(timer));
}

module.exports = { secondLaunch };
