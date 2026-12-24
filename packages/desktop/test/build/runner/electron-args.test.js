// The Electron launch args. A Linux CI runner cannot start Electron's SUID sandbox,
// so every app launch passes `--no-sandbox` there; a launch on macOS takes Chromium's
// pretend keychain, so no test asks the login one; a normal run adds the offline
// switch, which an extended run leaves off; every run loads the connect trap's preload
// file, which reads the run's mode itself; and the app dir comes last.
// The launch case starts devkit's recorded stand-in, which notes the args it was given.
// The last case starts a real Electron on Linux, and reads what it writes out on a crash.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/desktop/test');
const {
  NO_ELECTRON_REASON, resolveElectron, electronArgs, appEnv, spawnApp, childEnded, driveApp,
} = require('../../../dist/test/runners/app-child.js');
const { OFFLINE_ARGS } = require('../../../dist/vendor/devkit/test/offline-args.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');

const PACKAGE_ROOT = path.join(__dirname, '..', '..', '..');
const BIN = resolveElectron(PACKAGE_ROOT);
const CORE_FILTER = '/proc/self/coredump_filter';
const NO_CORE_FILTER = !fs.existsSync(CORE_FILTER) && `this system has no ${CORE_FILTER}`;

// What every launch's args end on: the file Electron loads before the app, then the app.
const APP_ARGS = ['-r', path.join(PACKAGE_ROOT, 'dist', 'vendor', 'devkit', 'test', 'connect-trap-preload.js'), '/x'];

// An Electron main that prints its own core setting, then ends.
const FILTER_MAIN = `
const fs = require('node:fs');
const { endRun } = require(${JSON.stringify(path.join(PACKAGE_ROOT, 'dist', 'utils', 'end-run.js'))});
process.stdout.write(fs.readFileSync(${JSON.stringify(CORE_FILTER)}, 'utf8'));
endRun(0);
`;

describe('electron launch args', () => {
  test('GITHUB_ACTIONS=true on linux launches with --no-sandbox', () => {
    assert.deepEqual(electronArgs('/x', { env: { GITHUB_ACTIONS: 'true' }, platform: 'linux' }), ['--no-sandbox', ...OFFLINE_ARGS, ...APP_ARGS]);
  });

  test('CI=true on linux launches with --no-sandbox', () => {
    assert.deepEqual(electronArgs('/x', { env: { CI: 'true' }, platform: 'linux' }), ['--no-sandbox', ...OFFLINE_ARGS, ...APP_ARGS]);
  });

  test('a CI env on darwin launches with the pretend keychain and no sandbox switch', () => {
    const args = electronArgs('/x', { env: { GITHUB_ACTIONS: 'true', CI: 'true' }, platform: 'darwin' });

    assert.deepEqual(args.slice(-APP_ARGS.length), APP_ARGS, 'a switch after the app folder is the app\'s, not Chromium\'s');
    assert.deepEqual(args.slice(0, -APP_ARGS.length).sort(), [...OFFLINE_ARGS, '--use-mock-keychain'].sort());
  });

  test('an empty env on linux launches with the offline switch alone', () => {
    assert.deepEqual(electronArgs('/x', { env: {}, platform: 'linux' }), [...OFFLINE_ARGS, ...APP_ARGS]);
  });

  test('an extended run launches with no offline switch, and still loads the trap\'s preload file', () => {
    assert.deepEqual(electronArgs('/x', { env: { TEST_EXTENDED_MODE: 'true' }, platform: 'linux' }), APP_ARGS);
  });

  test('an extended run on darwin still launches with the pretend keychain', () => {
    assert.deepEqual(electronArgs('/x', { env: { TEST_EXTENDED_MODE: 'true' }, platform: 'darwin' }), ['--use-mock-keychain', ...APP_ARGS]);
  });

  test('a launch given a data folder hands it to Chromium, ahead of the app folder', () => {
    assert.deepEqual(electronArgs('/x', { env: {}, platform: 'linux', profile: '/x/data' }), ['--user-data-dir=/x/data', ...OFFLINE_ARGS, ...APP_ARGS]);
  });

  test('an app launch starts the binary with the args for its env on this host', { skip: NO_RECORDED_TOOLS }, async () => {
    const root = mkTmp('desktop-electron-args-');
    const { env, calls } = recordTools({ electron: {} });
    const launchEnv = { ...env, CI: 'true' };
    delete launchEnv.TEST_EXTENDED_MODE;

    await driveApp({ bin: 'electron', entry: root, cwd: root, env: launchEnv, onLine: () => {}, label: 'args', cases: [] });

    // What the args are is the cases' above; the launch hands over the same ones.
    assert.deepEqual(calls().map(({ tool, args }) => ({ tool, args })), [{ tool: 'electron', args: electronArgs(root, { env: launchEnv }) }]);
  });

  test('a launched Electron writes no memory to its core, so a crashed page is reported at once', { skip: NO_CORE_FILTER || (!BIN && NO_ELECTRON_REASON) }, async () => {
    const root = mkTmp('desktop-core-filter-');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'core-filter-probe', main: 'main.js' }));
    fs.writeFileSync(path.join(root, 'main.js'), FILTER_MAIN);

    // CI's args carry `--no-sandbox`, which a container's root user needs.
    const child = spawnApp({ bin: BIN, entry: root, cwd: root, env: appEnv({ CI: 'true' }) });
    let stdout = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    const end = await childEnded(child);

    assert.deepEqual(end, { code: 0, signal: null }, 'how the app ended');
    assert.equal(stdout.trim(), '00000000');
  });
});
