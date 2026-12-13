/**
 * `writeTree(files, prefix)` from the door: every file lands at its relative
 * path, parents made, inside one fresh realpathed scratch folder.
 * `writeLinkedTree(files, prefix, links)` writes the same tree, then links each
 * package into its node_modules as an install has it.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, writeTree, writeLinkedTree } = require('@omega.js/devkit/test');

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

describe('writeLinkedTree', () => {
  test('writes the files, links each package at node_modules/<name>, and answers the folder', () => {
    const packages = writeTree({
      'scoped/package.json': '{ "name": "@omega-write-tree/scoped" }',
      'plain/package.json': '{ "name": "omega-write-tree-plain" }',
    }, 'omega-write-tree-packages-');
    const root = writeLinkedTree({ 'package.json': '{ "name": "scratch" }' }, 'omega-write-tree-linked-', {
      '@omega-write-tree/scoped': path.join(packages, 'scoped'),
      'omega-write-tree-plain': path.join(packages, 'plain'),
    });
    const scoped = path.join(root, 'node_modules', '@omega-write-tree', 'scoped');
    const plain = path.join(root, 'node_modules', 'omega-write-tree-plain');

    assert.match(path.basename(root), /^omega-write-tree-linked-/);
    assert.strictEqual(fs.readFileSync(path.join(root, 'package.json'), 'utf8'), '{ "name": "scratch" }');
    assert.strictEqual(fs.lstatSync(scoped).isSymbolicLink(), true);
    assert.strictEqual(fs.realpathSync(scoped), path.join(packages, 'scoped'));
    assert.strictEqual(fs.lstatSync(plain).isSymbolicLink(), true);
    assert.strictEqual(fs.realpathSync(plain), path.join(packages, 'plain'));
  });
});
