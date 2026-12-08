/**
 * `writeTree(files, prefix)` from the door: every file lands at its relative
 * path, parents made, inside one fresh realpathed scratch folder.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, writeTree } = require('@omega.js/devkit/test');

describe('writeTree', () => {
  test('writes each file under a new folder named by the prefix, and answers that folder', () => {
    const root = writeTree({ 'a.txt': 'top', 'deep/er/b.json': '{}' }, 'omega-write-tree-');

    assert.match(path.basename(root), /^omega-write-tree-/);
    assert.strictEqual(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'top');
    assert.strictEqual(fs.readFileSync(path.join(root, 'deep', 'er', 'b.json'), 'utf8'), '{}');
  });

  test('two calls with one prefix answer two separate folders', () => {
    const first = writeTree({ 'x.txt': '1' }, 'omega-write-tree-');
    const second = writeTree({ 'x.txt': '2' }, 'omega-write-tree-');

    assert.notStrictEqual(first, second);
    assert.strictEqual(fs.readFileSync(path.join(first, 'x.txt'), 'utf8'), '1');
  });
});
