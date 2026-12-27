/**
 * `makeTempDir(prefix)`: the runtime's one scratch folder, fresh and realpathed.
 * `isInTemp(folder)`: whether a folder lies in a temp folder of the computer.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { describe, test, describeRun, mkTmp, ownEnv, run } = require('@omega.js/devkit/test');

const { makeTempDir, isInTemp } = require('../../src/temp-dir.js');

describe('temp-dir', () => {
  test('makes a fresh realpathed folder named by the prefix, each call its own', (t) => {
    const first = makeTempDir('omega-temp-dir-');
    const second = makeTempDir('omega-temp-dir-');
    t.after(() => { first.remove(); second.remove(); });

    assert.match(path.basename(first.path()), /^omega-temp-dir-/);
    assert.strictEqual(fs.realpathSync(first.path()), first.path(), 'realpathed, so a child cwd prints the same path');
    assert.notStrictEqual(first.path(), second.path(), 'each call is its own folder');
    assert.strictEqual(fs.statSync(first.path()).isDirectory(), true);
  });

  test('its name is short enough for a program to open a unix socket in it', { skip: process.platform === 'win32' && 'a Windows pipe is no file' }, async (t) => {
    const dir = makeTempDir('oemu-');
    t.after(() => dir.remove());

    // The name firebase-tools gives each functions worker's socket; macOS takes a path of 103 characters at most.
    const server = net.createServer();
    t.after(() => server.close());
    await new Promise((resolve, reject) => { server.once('error', reject).listen(dir.path(`fire_emu_${'0'.repeat(16)}.sock`), resolve); });
    assert.strictEqual(server.listening, true);
  });

  test('a folder it made is in the temp folder', (t) => {
    const dir = makeTempDir('omega-temp-dir-');
    t.after(() => dir.remove());

    assert.strictEqual(isInTemp(dir.path()), true);
  });

  test('a folder in /tmp is in the temp folder for a process whose TMPDIR names another folder', { skip: process.platform === 'win32' && 'Windows has no /tmp' }, (t) => {
    const folder = fs.mkdtempSync('/tmp/omega-temp-dir-');
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const script = `process.stdout.write(String(require(${JSON.stringify(require.resolve('../../src/temp-dir.js'))}).isInTemp(process.argv[1])))`;

    const asked = run(process.execPath, ['-e', script, folder], { env: ownEnv({ TMPDIR: mkTmp('omega-temp-dir-other-') }) });

    assert.strictEqual(asked.stdout, 'true', describeRun(asked));
  });

  test('the temp folder itself, the home folder and a missing `tmp` under the home folder are not in it', () => {
    const missing = path.join(os.homedir(), `omega-temp-dir-${process.pid}`, 'tmp');

    for (const folder of [os.tmpdir(), os.homedir(), missing]) {
      assert.strictEqual(isInTemp(folder), false, folder);
    }
  });

  test('a link in the temp folder to a folder outside of it is not in it', () => {
    const link = path.join(mkTmp('omega-temp-dir-link-'), 'home');
    fs.symlinkSync(os.homedir(), link, 'dir');

    assert.strictEqual(isInTemp(link), false);
  });
});
