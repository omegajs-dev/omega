/**
 * `makeTempDir(prefix)`: the runtime's one scratch folder, fresh and realpathed.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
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
});
