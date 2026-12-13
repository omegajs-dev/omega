// The framework's attach-log-file shim over devkit's tee: the tee's own contract
// is pinned in devkit; this suite pins that the shim the verbs require IS that tee.
// Each case uses its OWN `createTee()`, never the singleton a verb's log tee holds,
// and passes an explicit `env`, so the tee's CI skip never decides a green run.

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp } = require('@omega.js/desktop/test');

const NO_CI = { env: {} };

describe('attach-log-file: tee stdout/stderr to a file', () => {
  const step = steps();

  test('exports the expected surface', step(() => {
    const mod = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'attach-log-file.js'));
    assert.strictEqual(typeof mod, 'function');
    assert.strictEqual(typeof mod.detach, 'function');
    assert.strictEqual(typeof mod.stripAnsi, 'function');
    assert.strictEqual(typeof mod.createTee, 'function');
  }));

  test('stripAnsi removes color escape codes', step(() => {
    const { stripAnsi } = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'attach-log-file.js'));
    const colored = '\x1B[31mred\x1B[0m and \x1B[32mgreen\x1B[0m';
    assert.strictEqual(stripAnsi(colored), 'red and green');
  }));

  test('attach + stdout.write + detach: file contains the writes, ANSI stripped', step(() => {
    const attach = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'attach-log-file.js'));
    const tee = attach.createTee();
    const tmpPath = path.join(mkTmp('desktop-log-'), 'test.log');
    try {
      // attach() returns the DETACH function; the writes themselves are
      // synchronous fd writes, so there is nothing to flush before reading.
      const detach = tee.attach(tmpPath, NO_CI);
      process.stdout.write('hello world\n');
      process.stdout.write('\x1B[31mcolored\x1B[0m line\n');
      detach();

      const contents = fs.readFileSync(tmpPath, 'utf8');
      assert.ok(contents.includes('hello world'), `expected ${JSON.stringify(contents)} to include ${JSON.stringify('hello world')}`);
      assert.ok(contents.includes('colored line'), `expected ${JSON.stringify(contents)} to include ${JSON.stringify('colored line')}`);
      assert.ok(!contents.includes('\x1B['), `expected ${JSON.stringify(contents)} not to include ${JSON.stringify('\x1B[')}`);
    } finally {
      tee.detach();
    }
  }));

  test('idempotent: attaching twice with the same path returns the same detach', step(() => {
    const attach = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'attach-log-file.js'));
    const tee = attach.createTee();
    const tmpPath = path.join(mkTmp('desktop-log-idem-'), 'test.log');
    try {
      const d1 = tee.attach(tmpPath, NO_CI);
      const d2 = tee.attach(tmpPath, NO_CI);
      assert.strictEqual(d1, d2);
    } finally {
      tee.detach();
    }
  }));

  test('attach with falsy path returns a no-op detach and patches nothing', step(() => {
    const attach = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'attach-log-file.js'));
    const tee = attach.createTee();
    const priorWrite = process.stdout.write;
    assert.strictEqual(typeof tee.attach(null, NO_CI), 'function');
    assert.strictEqual(typeof tee.attach('', NO_CI), 'function');
    assert.strictEqual(process.stdout.write, priorWrite);
  }));
});
