/**
 * `makeTempDir(prefix)`: the runtime's one scratch folder, fresh and realpathed.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { describe, test } = require('@omega.js/devkit/test');

const { makeTempDir } = require('../../src/temp-dir.js');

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
});
