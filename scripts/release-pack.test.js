/**
 * `packPackage()`, how every suite here packs a package: as it is built, and built first only when
 * its source is newer, so a run of the tests writes nothing in it. Each case has a monorepo of its own, whose
 * packages are built and packed for real.
 * Run: npm test -- scripts/release-pack.test.js
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, runOk } = require('@omega.js/devkit/test');
const { ownMonorepo, changeTimes } = require('../packages/devkit/test/lib/_own-monorepo.js');

/** Pack one package of `root` by that monorepo's own script: the tarball, and how it reads a file of it. */
async function packed(root, name) {
  const { packPackage } = require(path.join(root, 'scripts', 'release-check.js'));
  const { tarball, output } = await packPackage(name, mkTmp('omega-release-pack-'));
  assert.ok(tarball, `npm made no tarball of ${name}:\n${output}`);
  return (file) => runOk('tar', ['-xOzf', tarball, `package/${file}`]);
}

describe('packPackage', () => {
  test('a package that is up to date is packed as it stands, and nothing of it is written', async () => {
    const { root, router } = ownMonorepo();
    const before = changeTimes(router);

    const shipped = await packed(root, 'mcp-router');

    assert.strictEqual(shipped('dist/index.js'), fs.readFileSync(path.join(router, 'dist', 'index.js'), 'utf8'));
    assert.deepStrictEqual(changeTimes(router), before);
  });

  test('a package behind its source ships the new code', async () => {
    const { root, router } = ownMonorepo();
    const code = 'module.exports = 2;\n';
    fs.writeFileSync(path.join(router, 'src', 'index.js'), code);

    const shipped = await packed(root, 'mcp-router');

    assert.strictEqual(shipped('dist/index.js'), code);
  });

  test('a pack waits for a rebuild that holds the heal lock of its package, and ships what that one built', async () => {
    const { root, router } = ownMonorepo();
    const { withHealLock } = require(path.join(root, 'packages', 'devkit', 'src', 'local.js'));
    const built = path.join(router, 'dist', 'index.js');
    // Told apart from what a build of its own would ship
    const code = 'module.exports = 3;\n';

    let packing;
    await withHealLock(router, async () => {
      fs.rmSync(built);
      packing = packed(root, 'mcp-router');
      fs.writeFileSync(built, code);
    });
    const shipped = await packing;

    assert.strictEqual(shipped('dist/index.js'), code);
  });

  test('the manager ships a doc as it was written since its last build', async () => {
    const { root } = ownMonorepo();
    const doc = '# The map, with one more line\n';
    fs.writeFileSync(path.join(root, 'docs', 'omega.md'), doc);

    const shipped = await packed(root, 'manager');

    assert.strictEqual(shipped('docs/omega.md'), doc);
  });
});
