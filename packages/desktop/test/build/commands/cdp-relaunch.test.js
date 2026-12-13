// `omega cdp relaunch` run whole in a scratch target, as a brand root starts it:
// the `npm start` it spawns is a stand-in on PATH answering the app's DevTools
// port. Beside it, the count of an app's processes the quit step waits on.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, run, alive, pidIn, freePort, writeTree, verbEnv, SPAWN_TIMEOUT } = require('@omega.js/desktop/test');
const { typedFromEnv } = require('../../../dist/vendor/devkit/typed-path.js');

const CDP_DIR = path.join(__dirname, '..', '..', '..', 'dist', 'commands', 'cdp');

// The app `npm start` boots, as the toolkit sees it: one page, the main window's, on the CDP port.
const APP = `#!${process.execPath}
require('node:fs').writeFileSync('app.pid', String(process.pid));
require('node:http').createServer((request, response) => {
  response.end(JSON.stringify([{ type: 'page', url: 'file:///x/dist/views/main/index.html' }]));
}).listen(Number(process.env.OMEGA_CDP_PORT), '127.0.0.1');
`;

/** A folder holding one command of this name, its source a script, ahead of the machine's own on PATH. */
function pathWith(name, source) {
  const dir = writeTree({ [name]: source }, 'omega-cdp-path-');
  fs.chmodSync(path.join(dir, name), 0o755);
  return `${dir}${path.delimiter}${process.env.PATH}`;
}

/** The quit step's count of the app's processes, in a node of its own whose `pgrep` is this shell script. */
function countOn(pgrep) {
  const source = `console.log(require(${JSON.stringify(path.join(CDP_DIR, 'quit.js'))}).devProcsAlive())`;
  return run(process.execPath, ['-e', source], { env: verbEnv({ PATH: pathWith('pgrep', `#!/bin/sh\n${pgrep}\n`) }) });
}

describe('omega cdp relaunch', { skip: process.platform !== 'darwin' && 'relaunch and quit are macOS-only' }, () => {
  test('at a brand root, the log it points at is spelled from the folder the user typed in', { timeout: SPAWN_TIMEOUT * 2 }, async (t) => {
    const brand = writeTree({
      'config/omega.json5': "{ brand: { id: 'relaunch', name: 'Relaunch', url: 'https://relaunch.test' }, targets: { desktop: { type: 'desktop' } } }",
      'targets/desktop/package.json': JSON.stringify({ name: 'desktop', version: '1.0.0', private: true, dependencies: { '@omega.js/desktop': '*' } }),
    }, 'omega-cdp-relaunch-');
    const target = path.join(brand, 'targets', 'desktop');
    const app = () => pidIn(path.join(target, 'app.pid'));
    t.after(() => { if (app() > 0 && alive(app())) process.kill(app(), 'SIGKILL'); });

    const { status, output } = run(process.execPath, ['-e', `require(${JSON.stringify(path.join(CDP_DIR, 'relaunch.js'))})({}).catch((error) => { console.error(error); process.exit(1); })`], {
      cwd: target,
      env: verbEnv({ PATH: pathWith('npm', APP), OMEGA_CDP_PORT: String(await freePort()), ...typedFromEnv(brand, target) }),
      timeout: SPAWN_TIMEOUT,
    });

    assert.strictEqual(status, 0, output);
    assert.ok(output.includes('(targets/desktop/logs/dev.log)'), output);
  });
});

describe('the app processes a quit waits on', { skip: process.platform === 'win32' && 'no pgrep on Windows' }, () => {
  test('pgrep\'s own exit 1 is none running, and the pids it prints are counted', () => {
    assert.strictEqual(countOn('exit 1').stdout.trim(), '0');
    assert.strictEqual(countOn('echo 11; echo 12').stdout.trim(), '2');
  });

  test('any other failure is thrown with its reason, never read as none running', () => {
    const { status, stderr } = countOn("echo 'pgrep: bad pattern' >&2; exit 2");
    assert.strictEqual(status, 1, stderr);
    assert.match(stderr, /the app's processes could not be read: [^]*bad pattern/);
  });
});
