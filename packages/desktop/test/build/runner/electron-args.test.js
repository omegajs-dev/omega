// The Electron launch args. A Linux CI runner cannot start Electron's SUID sandbox,
// so every app launch passes `--no-sandbox` there; a normal run then adds the offline
// switch, which an extended run leaves off, and the app dir comes last.
// The launch case starts devkit's recorded stand-in, which notes the args it was given.

const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/desktop/test');
const { electronArgs, driveApp } = require('../../../dist/test/runners/app-child.js');
const { OFFLINE_ARGS } = require('../../../dist/vendor/devkit/test/offline-args.js');
const { recordTools, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');

describe('electron launch args', () => {
  test('GITHUB_ACTIONS=true on linux launches with --no-sandbox', () => {
    assert.deepEqual(electronArgs('/x', { env: { GITHUB_ACTIONS: 'true' }, platform: 'linux' }), ['--no-sandbox', ...OFFLINE_ARGS, '/x']);
  });

  test('CI=true on linux launches with --no-sandbox', () => {
    assert.deepEqual(electronArgs('/x', { env: { CI: 'true' }, platform: 'linux' }), ['--no-sandbox', ...OFFLINE_ARGS, '/x']);
  });

  test('a CI env on darwin launches with no sandbox switch', () => {
    assert.deepEqual(electronArgs('/x', { env: { GITHUB_ACTIONS: 'true', CI: 'true' }, platform: 'darwin' }), [...OFFLINE_ARGS, '/x']);
  });

  test('an empty env on linux launches with the offline switch alone', () => {
    assert.deepEqual(electronArgs('/x', { env: {}, platform: 'linux' }), [...OFFLINE_ARGS, '/x']);
  });

  test('an extended run launches with no offline switch', () => {
    assert.deepEqual(electronArgs('/x', { env: { TEST_EXTENDED_MODE: 'true' }, platform: 'linux' }), ['/x']);
  });

  test('an app launch starts the binary with the args for its env on this host, the offline switch included', { skip: NO_RECORDED_TOOLS }, async () => {
    const root = mkTmp('desktop-electron-args-');
    const { env, calls } = recordTools({ electron: {} });
    const launchEnv = { ...env, CI: 'true' };
    delete launchEnv.TEST_EXTENDED_MODE;

    await driveApp({ bin: 'electron', entry: root, cwd: root, env: launchEnv, onLine: () => {}, label: 'args', cases: [] });

    const wanted = process.platform === 'linux' ? ['--no-sandbox', ...OFFLINE_ARGS, root] : [...OFFLINE_ARGS, root];
    assert.deepEqual(calls().map(({ tool, args }) => ({ tool, args })), [{ tool: 'electron', args: wanted }]);
  });
});
