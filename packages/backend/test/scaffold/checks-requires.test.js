/**
 * Test: setup-tests relative requires resolve (pure logic). The lazy requires in
 * the live-project branches only execute during a real-project setup run, so a
 * broken path would first fail in a consumer's boot: every relative require in
 * the directory must resolve from its own location. The same blind spot hides a
 * free variable inside a check's run(), so functions-package's staged-manifest
 * comparison runs here over a real target manifest and its staged copy.
 *
 * Run (from packages/backend): npm test -- test/scaffold/checks-requires.test.js
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

const DIR = path.join(__dirname, '..', '..', 'dist', 'cli', 'commands', 'setup-tests');

// Runs the functions-package check over a temp target whose staged manifest sits at dist/package.json,
// naming Node `stagedNode`. A `runtime` is the target's own config setting, node.runtime.
async function runFunctionsPackage(targetDependencies, stagedDependencies, { stagedNode = '22', runtime = null } = {}) {
  const FunctionsPackageTest = require(path.join(DIR, 'functions-package.js'));
  const root = mkTmp('omega-functions-package-');
  const manifest = { name: 'app', version: '1.0.0', private: true, dependencies: targetDependencies };

  fs.mkdirSync(path.join(root, 'dist'));
  fs.writeFileSync(path.join(root, 'dist', 'package.json'), JSON.stringify({
    main: 'index.js',
    engines: { node: stagedNode },
    dependencies: stagedDependencies,
  }));

  if (runtime !== null) {
    fs.mkdirSync(path.join(root, 'config'));
    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), JSON.stringify({
      brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
      targets: { backend: { type: 'backend', node: { runtime } } },
    }));
  }

  const check = new FunctionsPackageTest({ package: manifest, main: { firebaseProjectPath: root, package: manifest } });

  return check.run();
}

describe('Setup-tests relative requires resolve', () => {
  test('every-relative-require-in-setup-tests-resolves', async () => {
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.js'));
    assert.strictEqual(files.length > 10, true, `setup-tests directory found (${files.length} modules)`);

    for (const file of files) {
      const source = fs.readFileSync(path.join(DIR, file), 'utf8');

      for (const match of source.matchAll(/require\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
        const target = match[1];
        let resolved = true;
        try {
          require.resolve(path.join(DIR, target));
        } catch (e) {
          resolved = false;
        }
        assert.strictEqual(resolved, true, `${file} requires "${target}" which does not resolve`);
      }
    }
  });

  test('functions-package-compares-the-staged-deps-against-the-target-manifest', async () => {
    const dependencies = { 'firebase-admin': '^13.0.0' };

    assert.strictEqual(await runFunctionsPackage(dependencies, dependencies), true, 'a staged manifest carrying the target deps passes');
  });

  test('functions-package-passes-an-already-staged-linked-brand', async () => {
    const target = { 'firebase-admin': '^13.0.0', '@omega.js/backend': 'file:../../packages/backend' };
    const staged = { 'firebase-admin': '^13.0.0', '@omega.js/backend': 'file:../../../packages/backend' };

    assert.strictEqual(await runFunctionsPackage(target, staged), true, 'a staged manifest carrying the rewritten file: spec passes');
  });

  test('functions-package-passes-staged-deps-in-another-order', async () => {
    const target = { 'firebase-admin': '^13.0.0', stripe: '^19.0.0' };
    const staged = { stripe: '^19.0.0', 'firebase-admin': '^13.0.0' };

    assert.strictEqual(await runFunctionsPackage(target, staged), true, 'the same deps pass whatever their order');
  });

  test('functions-package-fails-when-the-staged-deps-differ', async () => {
    const target = { 'firebase-admin': '^13.0.0' };
    const staged = { 'firebase-admin': '^12.0.0' };

    assert.strictEqual(await runFunctionsPackage(target, staged), false, 'a staged manifest whose deps drifted from the target fails');
  });

  test('functions-package-fails-when-the-staged-node-is-not-the-configured-runtime', async () => {
    const dependencies = { 'firebase-admin': '^13.0.0' };

    assert.strictEqual(await runFunctionsPackage(dependencies, dependencies, { stagedNode: '22', runtime: 24 }), false);
  });

  test('functions-package-passes-when-the-staged-node-is-the-configured-runtime', async () => {
    const dependencies = { 'firebase-admin': '^13.0.0' };

    assert.strictEqual(await runFunctionsPackage(dependencies, dependencies, { stagedNode: '24', runtime: 24 }), true);
  });
});
