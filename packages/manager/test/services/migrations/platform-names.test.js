/**
 * The platform-names migration, on a real brand folder: the retired platform
 * keys (`win`, `linux.snap`) take their new names in every config file a brand
 * owns, and the `macos` icon folder becomes `mac`.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

const platformNames = require('../../../src/services/migrations/ensure/platform-names.js');
const { stageBrand } = require('../../lib/migrations-fixtures.js');

const runPlatformNames = (root, options = {}) => platformNames({ brandRoot: root, options });

/** A brand whose config (and optionally a target's own) still says `win`/`snap`. */
function stagePlatformBrand({ brand = null, target = null, icons = [] } = {}) {
  const root = stageBrand();

  if (brand) jetpack.write(join(root, 'config', 'omega.json5'), brand);
  if (target) jetpack.write(join(root, 'targets', 'desktop', 'config', 'omega.json5'), target);
  for (const dir of icons) jetpack.write(join(root, dir, 'config', 'icons', 'macos', 'icon.png'), 'png-bytes');

  return root;
}

const readJson5 = (file) => JSON5.parse(jetpack.read(file));

describe('migrations-platform-names', () => {
  test('platform-names: a converged brand is a clean no-op', async () => {
    const root = stagePlatformBrand({
      brand: '{\n  brand: { id: "b" },\n  targets: {\n    desktop: { type: "desktop", platforms: { windows: { arch: ["x64"] }, linux: { formats: { snap: {} } } } },\n  },\n}\n',
    });

    const result = await runPlatformNames(root, { execute: true });

    assert.deepStrictEqual(result.output.platformNames, { migrated: false });
  });

  test('platform-names: the default run audits, naming every key, writing nothing', async () => {
    const brand = '{\n  brand: { id: "b" },\n  targets: {\n    desktop: {\n      type: "desktop",\n      platforms: {\n        win: { arch: ["x64"], oneClick: false },\n        linux: { snap: { enabled: true, channels: ["edge"] } },\n      },\n    },\n  },\n}\n';
    const root = stagePlatformBrand({ brand, icons: ['.'] });
    const before = jetpack.read(join(root, 'config', 'omega.json5'));

    const result = await runPlatformNames(root);

    assert.strictEqual(result.output.platformNames.audit, true);
    assert.deepStrictEqual(result.output.platformNames.keys, ['targets.desktop.platforms.win', 'targets.desktop.platforms.linux.snap']);
    assert.deepStrictEqual(result.output.platformNames.icons, [root]);
    assert.strictEqual(jetpack.read(join(root, 'config', 'omega.json5')), before, 'the file is byte-identical');
    assert.strictEqual(jetpack.exists(join(root, 'config', 'icons', 'macos')), 'dir', 'the icon dir is untouched');
  });

  test('platform-names: --execute rewrites the keys, keeps the settings, and renames the icon dir', async () => {
    const brand = '{\n  brand: { id: "b" },\n  targets: {\n    desktop: {\n      type: "desktop",\n      platforms: {\n        win: { arch: ["x64"], oneClick: false },\n        linux: { arch: ["x64"], snap: { enabled: true, channels: ["edge"], grade: "devel" } },\n      },\n    },\n  },\n}\n';
    const root = stagePlatformBrand({ brand, icons: ['.', join('targets', 'desktop')] });

    const result = await runPlatformNames(root, { execute: true });

    assert.strictEqual(result.output.platformNames.migrated, true);

    const config = readJson5(join(root, 'config', 'omega.json5'));
    const platforms = config.targets.desktop.platforms;
    assert.strictEqual(platforms.win, undefined, 'the retired key is gone: there is no dual read');
    assert.deepStrictEqual(platforms.windows, { arch: ['x64'], oneClick: false }, 'every setting travels');
    assert.strictEqual(platforms.linux.snap, undefined);
    assert.deepStrictEqual(platforms.linux.formats.snap, { channels: ['edge'], grade: 'devel' }, 'the snap settings move INSIDE the format, and the `enabled` flag is dropped');
    assert.deepStrictEqual(platforms.linux.arch, ['x64'], 'the platform keeps its own install knobs');

    for (const dir of [root, join(root, 'targets', 'desktop')]) {
      assert.strictEqual(jetpack.exists(join(dir, 'config', 'icons', 'macos')), false);
      assert.strictEqual(jetpack.read(join(dir, 'config', 'icons', 'mac', 'icon.png')), 'png-bytes');
    }

    // Idempotent: the rerun finds nothing left to move
    const again = await runPlatformNames(root, { execute: true });
    assert.deepStrictEqual(again.output.platformNames, { migrated: false });
  });

  test('platform-names: a disabled snap becomes the `false` that drops the format', async () => {
    const root = stagePlatformBrand({
      target: '{\n  platforms: {\n    linux: { snap: { enabled: false, channels: ["stable"] } },\n  },\n}\n',
    });

    const result = await runPlatformNames(root, { execute: true });

    assert.deepStrictEqual(result.output.platformNames.keys, ['platforms.linux.snap']);
    const config = readJson5(join(root, 'targets', 'desktop', 'config', 'omega.json5'));
    assert.strictEqual(config.platforms.linux.formats.snap, false, 'presence is the switch, so `false` is the whole statement');
  });

  test('platform-names: the keys are swept in EVERY file a brand owns, target files included', async () => {
    const root = stagePlatformBrand({
      brand: '{\n  brand: { id: "b" },\n  targets: {\n    app: { type: "desktop", platforms: { win: { arch: ["x64"] } } },\n  },\n}\n',
      target: '{\n  platforms: {\n    win: { oneClick: true },\n  },\n}\n',
    });

    const result = await runPlatformNames(root, { execute: true });

    assert.deepStrictEqual(result.output.platformNames.keys, ['targets.app.platforms.win', 'platforms.win'], 'the brand file names the key under its target, the target file at the top level');
    assert.deepStrictEqual(readJson5(join(root, 'config', 'omega.json5')).targets.app.platforms.windows, { arch: ['x64'] });
    assert.deepStrictEqual(readJson5(join(root, 'targets', 'desktop', 'config', 'omega.json5')).platforms.windows, { oneClick: true });
  });
});
