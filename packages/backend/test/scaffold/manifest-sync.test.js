/**
 * Test: cli/commands/setup-tests manifest discipline
 *
 * Fixes that WRITE the target manifest fresh-read it first: a fix earlier in
 * the run may have rewritten the file, and writing the boot-time snapshot
 * would erase what it added.
 */
const path = require('path');
const fs = require('fs');

const BaseTest = require('../../dist/cli/commands/setup-tests/base-test.js');
const NpmProjectScriptsTest = require('../../dist/cli/commands/setup-tests/npm-project-scripts.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

// A minimal instance around a temp target dir: `stale` is the boot-time
// in-memory manifest; the DISK manifest then diverges (npm added a dep)
function makeInstance(TestClass, dir, stale) {
  const context = { main: { package: stale, firebaseProjectPath: dir }, package: stale };
  const instance = new TestClass(context);
  return instance;
}

describe('Setup manifest sync (fresh-read writes)', () => {
  test('project-scripts-fix-preserves-npm-added-deps', async () => {
    const dir = mkTmp('manifest-sync-');
    const stale = { name: 'sync-app', dependencies: { '@omega.js/backend': '*' } };
    // Disk moved on: an npm fix added firebase-admin after boot
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      ...stale,
      dependencies: { ...stale.dependencies, 'firebase-admin': '^13.0.0' },
    }, null, 2));

    const instance = makeInstance(NpmProjectScriptsTest, dir, stale);
    await instance.fix();

    const written = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    assert.strictEqual(written.dependencies['firebase-admin'], '^13.0.0', 'the npm-added dep must survive a manifest-writing fix');
    assert.strictEqual(written.scripts.deploy, 'omega deploy', 'the fix still lands every framework-owned script');
    assert.strictEqual(instance.self.package.dependencies['firebase-admin'], '^13.0.0', 'the shared in-memory manifest resyncs to disk truth');
  });

  test('manifest-writing-fix-keeps-the-trailing-newline', async () => {
    const dir = mkTmp('manifest-sync-');
    const manifest = { name: 'newline-app', scripts: {} };
    // ensure-target's byte contract: npm's shape, trailing newline included
    fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

    const instance = makeInstance(NpmProjectScriptsTest, dir, manifest);
    await instance.fix();

    const bytes = fs.readFileSync(path.join(dir, 'package.json'), 'utf8');
    assert.strictEqual(bytes.endsWith('\n'), true, 'a setup-test fix keeps the trailing newline every sibling writer writes');
    assert.strictEqual(bytes.endsWith('\n\n'), false, 'exactly one, never a growing tail');
  });

  test('readTargetManifest-refreshes-in-place-keeping-object-identity', async () => {
    const dir = mkTmp('manifest-sync-');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fresh', dependencies: { x: '1' } }));

    const stale = { name: 'stale', scripts: { gone: 'yes' } };
    const instance = makeInstance(BaseTest, dir, stale);
    const returned = instance.readTargetManifest();

    assert.strictEqual(returned === stale, true, 'same object identity: every context view stays live');
    assert.strictEqual(stale.name, 'fresh', 'contents come from disk');
    assert.strictEqual(stale.scripts, undefined, 'stale keys are gone');
    assert.strictEqual(stale.dependencies.x, '1', 'disk keys are present');
  });
});
