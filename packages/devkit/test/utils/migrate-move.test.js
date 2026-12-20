/**
 * `migrateMove`: the one file move every `omega migrate` leg makes. A move
 * never overwrites: a destination already there is refused in both modes,
 * and nothing on disk changes.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');

const { migrateMove } = require('@omega.js/devkit/migrate-move');

const REFUSAL = 'refused a/x.js → b/x.js: b/x.js is already there; compare the two, keep one by hand, then run `omega migrate --execute` again';

// A temp root holding each relative path given with its own bytes
function stage(files) {
  const root = mkTmp('migrate-move-');
  for (const [rel, bytes] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), bytes);
  }
  return root;
}

const read = (root, rel) => (fs.existsSync(path.join(root, rel)) ? fs.readFileSync(path.join(root, rel), 'utf8') : null);

describe('migrate-move', () => {
  test('a bare run answers due and moves nothing', () => {
    const root = stage({ 'a/x.js': 'source\n' });

    assert.deepStrictEqual(migrateMove({ root, from: 'a/x.js', to: 'b/x.js' }), { kind: 'due', line: 'move a/x.js → b/x.js' });
    assert.strictEqual(read(root, 'a/x.js'), 'source\n');
    assert.strictEqual(read(root, 'b/x.js'), null);
  });

  test('execute moves the file, its bytes intact, and answers changed', () => {
    const root = stage({ 'a/x.js': 'source\n' });

    assert.deepStrictEqual(migrateMove({ root, from: 'a/x.js', to: 'b/x.js', execute: true }), { kind: 'changed', line: 'moved a/x.js → b/x.js' });
    assert.strictEqual(read(root, 'b/x.js'), 'source\n');
    assert.strictEqual(read(root, 'a/x.js'), null);
  });

  test('execute moves a folder whole', () => {
    const root = stage({ 'icons/macos/icon.png': 'png\n', 'icons/macos/tray/tray.png': 'tray\n' });

    assert.deepStrictEqual(migrateMove({ root, from: 'icons/macos', to: 'icons/mac', execute: true }), { kind: 'changed', line: 'moved icons/macos → icons/mac' });
    assert.strictEqual(read(root, 'icons/mac/icon.png'), 'png\n');
    assert.strictEqual(read(root, 'icons/mac/tray/tray.png'), 'tray\n');
    assert.strictEqual(fs.existsSync(path.join(root, 'icons', 'macos')), false);
  });

  test('a destination already there is refused in both modes, and both files keep their bytes', () => {
    for (const execute of [false, true]) {
      const root = stage({ 'a/x.js': 'old\n', 'b/x.js': 'new\n' });

      assert.deepStrictEqual(migrateMove({ root, from: 'a/x.js', to: 'b/x.js', execute }), { kind: 'errors', line: REFUSAL }, `execute: ${execute}`);
      assert.strictEqual(read(root, 'a/x.js'), 'old\n');
      assert.strictEqual(read(root, 'b/x.js'), 'new\n');
    }
  });

  test('no source answers null', () => {
    const root = stage({ 'b/x.js': 'new\n' });

    assert.strictEqual(migrateMove({ root, from: 'a/x.js', to: 'b/x.js', execute: true }), null);
  });
});
