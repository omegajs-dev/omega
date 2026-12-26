/**
 * Test: the target checks' loadFiles() reads remoteconfig.template.json from
 * the TARGET ROOT, where the check that WRITES it
 * (setup-tests/remoteconfig-template-file.js) puts it, never a pre-src/dist
 * `functions/` path. loadFiles() is plain file reads against a seeded temp
 * directory: no project, no emulator.
 *
 * Run (from packages/backend): npm test -- test/scaffold/load-files.test.js
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { loadFiles: loadTargetFiles } = require('../../dist/cli/utils/target-checks.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const REMOTECONFIG = {
  conditions: [],
  parameters: {
    omega_test_parameter: { defaultValue: { value: 'seeded' } },
  },
};

// A temp target root outside any brand tree: no omega.json5 above it, so
// loadFiles() resolves an empty config and only the file reads run.
function seedTarget() {
  const targetPath = jetpack.tmpDir({ prefix: 'omega-setup-load-files-' }).path();

  jetpack.write(path.join(targetPath, 'package.json'), JSON.stringify({ name: 'seeded-app' }, null, 2));
  jetpack.write(path.join(targetPath, 'remoteconfig.template.json'), JSON.stringify(REMOTECONFIG, null, 2));

  return targetPath;
}

function loadFiles(targetPath) {
  return loadTargetFiles({ firebaseProjectPath: targetPath, argv: {}, options: {} });
}

describe('target checks: loadFiles() reads the target-root remoteconfig template', () => {
  test('remoteconfig-template-loads-from-the-target-root', async () => {
    const targetPath = seedTarget();

    try {
      const main = loadFiles(targetPath);

      assert.deepStrictEqual(main.remoteconfigJSON, REMOTECONFIG, 'the target-root remoteconfig.template.json must be loaded, not an empty object');
      assert.strictEqual(main.package.name, 'seeded-app', 'the target manifest still loads from the same root');
    } finally {
      jetpack.remove(targetPath);
    }
  });

  test('a file with a typo stops the read naming the file and the reason', () => {
    const targetPath = seedTarget();
    const broken = path.join(targetPath, 'firebase.json');

    try {
      jetpack.write(broken, '{ "functions": { "source": "dist" }');

      assert.throws(() => loadFiles(targetPath), { message: `Failed to parse ${broken}: JSON5: invalid end of input at 1:36` });
    } finally {
      jetpack.remove(targetPath);
    }
  });

  test('an empty file reads as an empty object, like a missing one', () => {
    const targetPath = seedTarget();

    try {
      jetpack.write(path.join(targetPath, 'firebase.json'), '');

      const main = loadFiles(targetPath);

      assert.deepStrictEqual([main.firebaseJSON, main.firebaseRC], [{}, {}]);
    } finally {
      jetpack.remove(targetPath);
    }
  });
});
