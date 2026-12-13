// The Electron launch args. A Linux CI runner cannot start Electron's SUID sandbox,
// so every app launch passes `--no-sandbox` there and the app dir alone elsewhere.
// The launch case starts a real child that prints the args it was given.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/desktop/test');
const { electronArgs, driveApp, EVENT_PREFIX } = require('../../../dist/test/runners/app-child.js');

// A stand-in for the Electron binary: a Node program that reports its args as one event line.
const ARGV_REPORTER = `#!/usr/bin/env node
process.stdout.write('${EVENT_PREFIX}' + JSON.stringify(process.argv.slice(2)) + '\\n');
`;

describe('electron launch args', () => {
  test('GITHUB_ACTIONS=true on linux launches with --no-sandbox', () => {
    assert.deepEqual(electronArgs('/x', { env: { GITHUB_ACTIONS: 'true' }, platform: 'linux' }), ['--no-sandbox', '/x']);
  });

  test('CI=true on linux launches with --no-sandbox', () => {
    assert.deepEqual(electronArgs('/x', { env: { CI: 'true' }, platform: 'linux' }), ['--no-sandbox', '/x']);
  });

  test('a CI env on darwin launches unchanged', () => {
    assert.deepEqual(electronArgs('/x', { env: { GITHUB_ACTIONS: 'true', CI: 'true' }, platform: 'darwin' }), ['/x']);
  });

  test('an empty env on linux launches unchanged', () => {
    assert.deepEqual(electronArgs('/x', { env: {}, platform: 'linux' }), ['/x']);
  });

  test('an app launch starts the binary with the args for its env on this host', { skip: process.platform === 'win32' ? 'the stand-in binary is a #! script, which Windows does not start' : false }, async () => {
    const root = mkTmp('desktop-electron-args-');
    const bin = path.join(root, 'electron');
    fs.writeFileSync(bin, ARGV_REPORTER, { mode: 0o755 });
    const lines = [];

    await driveApp({ bin, entry: root, cwd: root, env: { PATH: process.env.PATH, CI: 'true' }, onLine: (line) => lines.push(line), label: 'args', cases: [] });

    const wanted = process.platform === 'linux' ? ['--no-sandbox', root] : [root];
    assert.deepEqual(lines, [`${EVENT_PREFIX}${JSON.stringify(wanted)}`]);
  });
});
