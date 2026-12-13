/**
 * The target type table: one frozen row per target type, the one home every
 * per-type rule derives from. The frameworks are pinned against the package
 * folders on disk, and the walk order against the verb table's TARGET_ORDER.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { TARGET_TYPE_ROWS, targetType } = require('../../src/target-types.js');
const { validateConfig, TARGET_TYPES } = require('../../src/index.js');

const PACKAGES_DIR = path.join(__dirname, '..', '..', '..');

// Every package folder that holds a manifest, as { dir, manifest }
function packageManifests() {
  return fs.readdirSync(PACKAGES_DIR)
    .filter((dir) => fs.existsSync(path.join(PACKAGES_DIR, dir, 'package.json')))
    .map((dir) => ({ dir, manifest: JSON.parse(fs.readFileSync(path.join(PACKAGES_DIR, dir, 'package.json'), 'utf8')) }));
}

describe('target-types', () => {
  test('the rows are frozen, one per type in the schema order, and an unknown id answers null', () => {
    assert.deepStrictEqual(TARGET_TYPE_ROWS.map((row) => row.id), ['web', 'backend', 'desktop', 'extension', 'mobile']);
    assert.strictEqual(Object.isFrozen(TARGET_TYPE_ROWS), true, 'the table itself is frozen');
    for (const row of TARGET_TYPE_ROWS) assert.strictEqual(Object.isFrozen(row), true, `${row.id} row is frozen`);

    assert.deepStrictEqual(Object.fromEntries(TARGET_TYPE_ROWS.map((row) => [row.id, row.translates])), { web: true, backend: false, desktop: false, extension: true, mobile: false }, 'every row says translates outright');

    assert.strictEqual(targetType('desktop'), TARGET_TYPE_ROWS[2]);
    assert.strictEqual(targetType('website'), null);
    assert.strictEqual(targetType('custom'), null, 'custom is no type with rules');
  });

  test('sorted by walkRank the rows walk backend, web, extension, desktop, mobile, and TARGET_ORDER is that walk', () => {
    const walk = [...TARGET_TYPE_ROWS].sort((a, b) => a.walkRank - b.walkRank).map((row) => row.id);
    const { TARGET_ORDER } = require('@omega.js/devkit/verbs');

    assert.deepStrictEqual(walk, ['backend', 'web', 'extension', 'desktop', 'mobile']);
    assert.deepStrictEqual(TARGET_ORDER, walk);
  });

  test('every row framework is the package on disk at packages/<id>, and every framework package has a row', () => {
    const framed = TARGET_TYPE_ROWS.filter((row) => row.framework);
    for (const row of framed) {
      const manifest = JSON.parse(fs.readFileSync(path.join(PACKAGES_DIR, row.id, 'package.json'), 'utf8'));
      assert.strictEqual(manifest.name, row.framework, `packages/${row.id}`);
    }

    // A framework package ships the `omega` bin and scaffolds a target
    const frameworks = packageManifests()
      .filter(({ manifest }) => manifest.bin && manifest.bin.omega && manifest.exports && manifest.exports['./ensure-target']);
    assert.strictEqual(frameworks.length > 0, true, 'the walk found the framework packages');
    for (const { dir, manifest } of frameworks) {
      assert.strictEqual(framed.some((row) => row.framework === manifest.name), true, `packages/${dir} (${manifest.name}) has a row`);
    }

    const bare = TARGET_TYPE_ROWS.filter((row) => !row.framework);
    assert.deepStrictEqual(bare.map((row) => row.id), ['mobile'], 'only mobile has no framework');
    assert.strictEqual(bare.every((row) => row.reserved === true), true, 'a row with no framework is reserved');
  });

  test('the schema takes exactly the row ids plus custom as a target type', () => {
    const types = [...TARGET_TYPE_ROWS.map((row) => row.id), 'custom'];
    assert.deepStrictEqual(TARGET_TYPES, types);

    const brand = { brand: { id: 'sandbox-brand', name: 'Sandbox Brand' } };
    const targets = Object.fromEntries(types.map((type) => [type, { type }]));
    assert.deepStrictEqual(validateConfig({ ...brand, targets }).errors, []);

    const { errors } = validateConfig({ ...brand, targets: { app: { type: 'ios' } } });
    assert.strictEqual(errors.some((error) => error.includes('config.targets.app must declare `type`')), true, errors.join(' | '));
  });

  test('with no pick, onboarding defaults to web alone and `omega dev` to web and backend', () => {
    assert.deepStrictEqual(TARGET_TYPE_ROWS.filter((row) => row.onboardDefault).map((row) => row.id), ['web']);
    assert.deepStrictEqual(TARGET_TYPE_ROWS.filter((row) => row.devDefault).map((row) => row.id), ['web', 'backend']);
  });
});
