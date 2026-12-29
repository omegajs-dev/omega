/**
 * clean-dirs tests: dirs with content are emptied where they stand, missing
 * dirs are created, and a space or an apostrophe in a path is part of its name.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');
require('../lib/_sweep-temp.js');
const fs = require('node:fs');
const path = require('node:path');

const { cleanDirs } = require('../../src/clean-dirs.js');

const TEMP_ROOT = path.join(__dirname, '..', '..', '.temp');

describe('clean-dirs', () => {
  test('clean-dirs: empties existing dirs, creates missing ones, handles spaces and an apostrophe', (t) => {
    const root = path.join(TEMP_ROOT, `clean-dirs-${process.pid}`);
    fs.rmSync(root, { recursive: true, force: true });
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));

    const full = path.join(root, 'dist');
    const spaced = path.join(root, 'with space');
    const possessive = path.join(root, "Acme's site", 'dist');
    const missing = path.join(root, 'never-existed');

    fs.mkdirSync(path.join(full, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(full, 'nested', 'artifact.js'), 'x');
    for (const dir of [spaced, possessive]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'artifact.css'), 'y');
    }

    cleanDirs([full, spaced, possessive, missing]);

    for (const dir of [full, spaced, possessive, missing]) {
      assert.strictEqual(fs.existsSync(dir), true, `${dir} should exist`);
      assert.deepStrictEqual(fs.readdirSync(dir), [], `${dir} should be empty`);
    }
  });

  test('clean-dirs: the folder around an emptied one is not written', () => {
    const target = mkTmp('omega-clean-dirs-');
    const dist = path.join(target, 'dist');
    fs.mkdirSync(path.join(dist, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'nested', 'artifact.js'), 'x');
    // Moves when anything in the folder is made, renamed or removed
    const changedAt = () => fs.statSync(target, { bigint: true }).ctimeNs;
    const before = changedAt();

    cleanDirs([dist]);

    assert.deepStrictEqual(fs.readdirSync(dist), []);
    assert.strictEqual(changedAt(), before);
  });
});
