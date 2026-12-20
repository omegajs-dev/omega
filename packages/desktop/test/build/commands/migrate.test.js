// migrateTarget: the desktop leg of the brand root's `omega migrate`. It moves
// the old mac icon folder, `config/icons/macos/`, to `config/icons/mac/`, and
// refuses the move when the new folder is already there.

const path = require('path');
const fs = require('fs');
const jetpack = require('fs-jetpack');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const { migrateTarget } = require(path.join(SRC, 'commands', 'lib', 'migrate.js'));
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/desktop/test');

const REFUSAL = 'refused config/icons/macos → config/icons/mac: config/icons/mac is already there; compare the two, keep one by hand, then run `omega migrate --execute` again';

// A desktop target holding the old mac icon folder
function stageMacosIcons() {
  const tmp = mkTmp('desktop-migrate-');
  jetpack.write(path.join(tmp, 'config', 'icons', 'macos', 'icon.png'), 'macos-icon\n');
  return tmp;
}

describe('migrateTarget: the desktop leg moves the mac icon folder', () => {
  test('a target with no old icon folder answers three empty lists, and nothing is written', () => {
    const tmp = mkTmp('desktop-migrate-');

    assert.deepStrictEqual(migrateTarget(tmp), { due: [], changed: [], errors: [] });
    assert.deepStrictEqual(migrateTarget(tmp, { execute: true }), { due: [], changed: [], errors: [] });
    assert.deepStrictEqual(fs.readdirSync(tmp), []);
  });

  test('a bare run lists the move and moves nothing', () => {
    const tmp = stageMacosIcons();

    assert.deepStrictEqual(migrateTarget(tmp), { due: ['move config/icons/macos → config/icons/mac'], changed: [], errors: [] });
    assert.strictEqual(jetpack.read(path.join(tmp, 'config', 'icons', 'macos', 'icon.png')), 'macos-icon\n');
    assert.strictEqual(fs.existsSync(path.join(tmp, 'config', 'icons', 'mac')), false);
  });

  test('execute moves the folder, its files intact, and a second run finds nothing', () => {
    const tmp = stageMacosIcons();

    assert.deepStrictEqual(migrateTarget(tmp, { execute: true }), { due: [], changed: ['moved config/icons/macos → config/icons/mac'], errors: [] });
    assert.strictEqual(jetpack.read(path.join(tmp, 'config', 'icons', 'mac', 'icon.png')), 'macos-icon\n');
    assert.strictEqual(fs.existsSync(path.join(tmp, 'config', 'icons', 'macos')), false);
    assert.deepStrictEqual(migrateTarget(tmp, { execute: true }), { due: [], changed: [], errors: [] });
  });

  test('a mac folder already there refuses the move in both modes, and both folders stay as they were', () => {
    const tmp = stageMacosIcons();
    jetpack.write(path.join(tmp, 'config', 'icons', 'mac', 'icon.png'), 'mac-icon\n');

    assert.deepStrictEqual(migrateTarget(tmp), { due: [], changed: [], errors: [REFUSAL] });
    assert.deepStrictEqual(migrateTarget(tmp, { execute: true }), { due: [], changed: [], errors: [REFUSAL] });
    assert.strictEqual(jetpack.read(path.join(tmp, 'config', 'icons', 'macos', 'icon.png')), 'macos-icon\n');
    assert.strictEqual(jetpack.read(path.join(tmp, 'config', 'icons', 'mac', 'icon.png')), 'mac-icon\n');
  });
});
