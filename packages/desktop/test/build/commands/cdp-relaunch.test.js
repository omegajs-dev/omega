// `omega cdp relaunch` run whole in a scratch target, as a brand root starts it:
// the `npm start` it spawns is a stand-in on PATH answering the app's DevTools
// port. What the quit step waits on is cdp-quit.test.js.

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
