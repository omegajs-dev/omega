// Build-layer tests for the signing event log. Two things matter and neither
// needs a Windows box: WHERE the file lands, and that a first write into a
// directory nobody created yet actually lands instead of being dropped.

require('../../../dist/test/utils/runner-scratch.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, withEnv } = require('@omega.js/desktop/test');

const eventsPath = path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'sign-events.js');
const runner     = require(path.join(__dirname, '..', '..', '..', 'dist', 'commands', 'runner.js'));
const signEvents = require(eventsPath);

describe('sign-events: log path resolution + first write', () => {
  test('OMEGA_SIGN_LOG wins over everything', () => {
    assert.deepStrictEqual(signEvents.resolveLogPath({
      OMEGA_SIGN_LOG:    '/tmp/explicit.log',
      OMEGA_RUNNER_HOME: '/tmp/home',
    }, 'win32'), { file: '/tmp/explicit.log', home: null });
  });

  test('OMEGA_RUNNER_HOME is next: the log sits beside the runner it belongs to', () => {
    assert.deepStrictEqual(signEvents.resolveLogPath({ OMEGA_RUNNER_HOME: '/tmp/home' }, 'win32'), { file: path.join('/tmp/home', 'omega-signing.log'), home: '/tmp/home' });
  });

  test('the Windows default follows defaultRunnerHome(), not a hardcoded C:\\actions-runners', () => {
    // C:\actions-runners\omega-signing.log is a path the per-user install never
    // creates, so a hardcoded default drops every event on a box that has not
    // set OMEGA_RUNNER_HOME.
    const env = { LOCALAPPDATA: path.join('C:', 'Users', 'ian', 'AppData', 'Local') };
    assert.strictEqual(signEvents.resolveLogPath(env, 'win32').file, path.join(runner.defaultRunnerHome('win32', env), 'omega-signing.log'));
    assert.doesNotMatch(signEvents.resolveLogPath(env, 'win32').file, /actions-runners/);
  });

  test('off Windows: the CI root, then logs/signing.log', () => {
    assert.deepStrictEqual(signEvents.resolveLogPath({ RUNNER_WORKSPACE: '/ci/work' }, 'darwin'), { file: path.join('/ci/work', 'omega-signing.log'), home: null });
    assert.deepStrictEqual(signEvents.resolveLogPath({}, 'darwin'), { file: path.join(process.cwd(), 'logs', 'signing.log'), home: null });
  });

  test('the first emit creates the parent directory instead of dropping the event', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-sign-events-'));
    const target  = path.join(scratch, 'never-created', 'omega-signing.log');

    // Re-require the module so it resolves against our scratch path: this
    // exercises the real emit(), not a test-only seam.
    const resolved = require.resolve(eventsPath);
    delete require.cache[resolved];

    try {
      withEnv({ OMEGA_SIGN_LOG: target }, () => {
        const fresh = require(resolved);
        assert.strictEqual(fresh.getLogPath(), target);
        fresh.emit('sign-start', { file: 'App.exe', mode: 'thumbprint' });
      });

      assert.strictEqual(fs.existsSync(target), true);
      const written = JSON.parse(fs.readFileSync(target, 'utf8').trim());
      assert.strictEqual(written.event, 'sign-start');
      assert.strictEqual(written.file, 'App.exe');
      assert.strictEqual(written.mode, 'thumbprint');
      assert.strictEqual(typeof written.ts, 'string');
    } finally {
      delete require.cache[resolved];
      require(resolved);   // restore the process-wide instance, under the env put back
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  test('a test run whose runner home is not a scratch writes no omega-signing.log there, and names no log', () => {
    // A folder outside .temp and the OS temp dir stands in for the box's real
    // home. Like the runner.log tee, emit writes nowhere there and says nothing:
    // a throw fails the case as surely as a file left behind.
    const home = fs.mkdtempSync(path.join(os.homedir(), 'omega-runner-real-'));
    const resolved = require.resolve(eventsPath);
    // The module resolves its path from process.env at require time, so the
    // env is set around a fresh require.
    delete require.cache[resolved];

    try {
      assert.strictEqual(runner.isScratchRunnerHome(home), false);
      withEnv({ OMEGA_RUNNER_HOME: home, OMEGA_SIGN_LOG: undefined }, () => {
        const events = require(resolved);
        events.emit('sign-start', { file: 'App.exe', mode: 'thumbprint' });
        assert.deepStrictEqual(fs.readdirSync(home), []);
        // sign-windows prints the path it reads here, so a log never written has none.
        assert.strictEqual(events.writtenLogPath(), null);
      });
    } finally {
      delete require.cache[resolved];
      require(resolved);   // restore the process-wide instance, under the env put back
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
