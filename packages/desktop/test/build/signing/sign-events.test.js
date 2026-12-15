// Build-layer tests for the signing event log. Two things matter and neither
// needs a Windows box: WHERE the file lands, and that a first write into a
// directory nobody created yet actually lands instead of being dropped.

require('../../../dist/test/utils/runner-scratch.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, applyEnv } = require('@omega.js/desktop/test');

const runner     = require(path.join(__dirname, '..', '..', '..', 'dist', 'commands', 'runner.js'));
const signEvents = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'sign-helpers', 'sign-events.js'));

// For the whole file, once runner.js has frozen its scratch: the process names no home
// either, so an env that names none reaches the defaults these cases pin.
applyEnv(['OMEGA_RUNNER_HOME']);

const ON_WINDOWS = process.platform === 'win32';

describe('sign-events: log path resolution + first write', () => {
  test('OMEGA_SIGN_LOG wins over everything', () => {
    assert.deepStrictEqual(signEvents.resolveLogPath({
      env: {
        OMEGA_SIGN_LOG:    '/tmp/explicit.log',
        OMEGA_RUNNER_HOME: '/tmp/home',
      },
    }), { file: '/tmp/explicit.log', home: null });
  });

  test('OMEGA_RUNNER_HOME is next: the log sits beside the runner it belongs to', () => {
    assert.deepStrictEqual(signEvents.resolveLogPath({ env: { OMEGA_RUNNER_HOME: '/tmp/home' } }), { file: path.join('/tmp/home', 'omega-signing.log'), home: '/tmp/home' });
  });

  test('the Windows default is the box\'s own per-user home, not a hardcoded C:\\actions-runners', (t) => {
    // C:\actions-runners\omega-signing.log is a path the per-user install never
    // creates, so a hardcoded default drops every event on a box that has not
    // set OMEGA_RUNNER_HOME. Only Windows has a default home, whatever machine this is.
    t.mock.property(process, 'platform', 'win32');
    const LOCALAPPDATA = path.join('C:', 'Users', 'ian', 'AppData', 'Local');
    const home = path.join(LOCALAPPDATA, 'omega-runner');
    assert.deepStrictEqual(signEvents.resolveLogPath({ env: { LOCALAPPDATA } }), { file: path.join(home, 'omega-signing.log'), home });
  });

  test('off Windows: the CI root, then logs/signing.log', { skip: ON_WINDOWS && 'a Windows machine has a default runner home' }, () => {
    assert.deepStrictEqual(signEvents.resolveLogPath({ env: { RUNNER_WORKSPACE: '/ci/work' } }), { file: path.join('/ci/work', 'omega-signing.log'), home: null });
    assert.deepStrictEqual(signEvents.resolveLogPath({ env: {} }), { file: path.join(process.cwd(), 'logs', 'signing.log'), home: null });
  });

  test('the first emit creates the parent directory instead of dropping the event', () => {
    const target = path.join(mkTmp('omega-sign-events-'), 'never-created', 'omega-signing.log');
    const env = ownEnv({ OMEGA_SIGN_LOG: target });

    assert.strictEqual(signEvents.getLogPath({ env }), target);
    signEvents.emit('sign-start', { file: 'App.exe', mode: 'thumbprint' }, { env });

    assert.strictEqual(fs.existsSync(target), true);
    const written = JSON.parse(fs.readFileSync(target, 'utf8').trim());
    assert.strictEqual(written.event, 'sign-start');
    assert.strictEqual(written.file, 'App.exe');
    assert.strictEqual(written.mode, 'thumbprint');
    assert.strictEqual(typeof written.ts, 'string');
  });

  test('a test run whose runner home is not a scratch writes no omega-signing.log there, and names no log', () => {
    // A folder outside .temp and the OS temp dir stands in for the box's real
    // home. Like the runner.log tee, emit writes nowhere there and says nothing:
    // a throw fails the case as surely as a file left behind.
    const home = fs.mkdtempSync(path.join(os.homedir(), 'omega-runner-real-'));
    const env = ownEnv({ OMEGA_RUNNER_HOME: home, OMEGA_SIGN_LOG: undefined });

    try {
      assert.strictEqual(runner.isScratchRunnerHome(home), false);
      signEvents.emit('sign-start', { file: 'App.exe', mode: 'thumbprint' }, { env });
      assert.deepStrictEqual(fs.readdirSync(home), []);
      // sign-windows prints the path it reads here, so a log never written has none.
      assert.strictEqual(signEvents.writtenLogPath({ env }), null);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
