/**
 * The target type table: one frozen row per target type, the one home every
 * per-type rule derives from. The frameworks are pinned against the package
 * folders on disk, and the walk order against the verb table's TARGET_ORDER.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { TARGET_TYPE_ROWS, targetType } = require('../src/target-types.js');
const { validateConfig, TARGET_TYPES } = require('../src/index.js');

const PACKAGES_DIR = path.join(__dirname, '..', '..');

// Every package folder that holds a manifest, as { dir, manifest }
function packageManifests() {
  return fs.readdirSync(PACKAGES_DIR)
    .filter((dir) => fs.existsSync(path.join(PACKAGES_DIR, dir, 'package.json')))
    .map((dir) => ({ dir, manifest: JSON.parse(fs.readFileSync(path.join(PACKAGES_DIR, dir, 'package.json'), 'utf8')) }));
}

describe('target-types', () => {
  test('the rows are frozen, one per type in the schema order, and an unknown id answers null', () => {
    expect(TARGET_TYPE_ROWS.map((row) => row.id)).toStrictEqual(['web', 'backend', 'desktop', 'extension', 'mobile']);
    expect(Object.isFrozen(TARGET_TYPE_ROWS), 'the table itself is frozen').toBe(true);
    for (const row of TARGET_TYPE_ROWS) expect(Object.isFrozen(row), `${row.id} row is frozen`).toBe(true);

    expect(Object.fromEntries(TARGET_TYPE_ROWS.map((row) => [row.id, row.translates])), 'every row says translates outright')
      .toStrictEqual({ web: true, backend: false, desktop: false, extension: true, mobile: false });

    expect(targetType('desktop')).toBe(TARGET_TYPE_ROWS[2]);
    expect(targetType('website')).toBe(null);
    expect(targetType('custom'), 'custom is no type with rules').toBe(null);
  });

  test('sorted by walkRank the rows walk backend, web, extension, desktop, mobile, and TARGET_ORDER is that walk', () => {
    const walk = [...TARGET_TYPE_ROWS].sort((a, b) => a.walkRank - b.walkRank).map((row) => row.id);
    const { TARGET_ORDER } = require('@omega.js/devkit/verbs');

    expect(walk).toStrictEqual(['backend', 'web', 'extension', 'desktop', 'mobile']);
    expect(TARGET_ORDER).toStrictEqual(walk);
  });

  test('every row framework is the package on disk at packages/<id>, and every framework package has a row', () => {
    const framed = TARGET_TYPE_ROWS.filter((row) => row.framework);
    for (const row of framed) {
      const manifest = JSON.parse(fs.readFileSync(path.join(PACKAGES_DIR, row.id, 'package.json'), 'utf8'));
      expect(manifest.name, `packages/${row.id}`).toBe(row.framework);
    }

    // A framework package ships the `omega` bin and scaffolds a target
    const frameworks = packageManifests()
      .filter(({ manifest }) => manifest.bin && manifest.bin.omega && manifest.exports && manifest.exports['./ensure-target']);
    expect(frameworks.length > 0, 'the walk found the framework packages').toBe(true);
    for (const { dir, manifest } of frameworks) {
      expect(framed.some((row) => row.framework === manifest.name), `packages/${dir} (${manifest.name}) has a row`).toBe(true);
    }

    const bare = TARGET_TYPE_ROWS.filter((row) => !row.framework);
    expect(bare.map((row) => row.id), 'only mobile has no framework').toStrictEqual(['mobile']);
    expect(bare.every((row) => row.reserved === true), 'a row with no framework is reserved').toBe(true);
  });

  test('the schema takes exactly the row ids plus custom as a target type', () => {
    const types = [...TARGET_TYPE_ROWS.map((row) => row.id), 'custom'];
    expect(TARGET_TYPES).toStrictEqual(types);

    const brand = { brand: { id: 'sandbox-brand', name: 'Sandbox Brand' } };
    const targets = Object.fromEntries(types.map((type) => [type, { type }]));
    expect(validateConfig({ ...brand, targets }).errors).toStrictEqual([]);

    const { errors } = validateConfig({ ...brand, targets: { app: { type: 'ios' } } });
    expect(errors.some((error) => error.includes('config.targets.app must declare `type`')), errors.join(' | ')).toBe(true);
  });

  test('with no pick, onboarding defaults to web alone and `omega dev` to web and backend', () => {
    expect(TARGET_TYPE_ROWS.filter((row) => row.onboardDefault).map((row) => row.id)).toStrictEqual(['web']);
    expect(TARGET_TYPE_ROWS.filter((row) => row.devDefault).map((row) => row.id)).toStrictEqual(['web', 'backend']);
  });
});
