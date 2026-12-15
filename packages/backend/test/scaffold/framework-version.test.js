/**
 * Test: cli/commands/setup-tests/omega-backend.js, the framework version check
 *
 * The check reads the @omega.js/backend the target RESOLVES (walking up
 * node_modules, so workspace hoisting and file: links both count), never the
 * manifest pin.
 * A resolved monorepo checkout passes whatever the manifest says; a registry
 * copy behind latest WARNS naming `npx omega update`. The check never installs
 * and never exits: `omega update` is the one updater.
 */
const path = require('path');
const fs = require('fs');

const OmegaBackendTest = require('../../dist/cli/commands/setup-tests/omega-backend.js');
const { startRegistry } = require('../../dist/vendor/devkit/test/loopback-registry.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureConsole } = require('@omega.js/backend/test');

const PKG = '@omega.js/backend';

function writeJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

// A check instance around a target dir whose manifest pins `pinned`, on an env that sets
// npm to a registry of the case's own holding `latest`. `asked` is the paths it was asked for.
async function makeInstance(t, targetDir, pinned, latest) {
  const manifest = { name: 'version-app', dependencies: { [PKG]: pinned } };
  writeJSON(path.join(targetDir, 'package.json'), manifest);

  const registry = await startRegistry({ [PKG]: { latest, versions: [latest] } });
  t.after(() => registry.close());

  const instance = new OmegaBackendTest({ main: { package: manifest, firebaseProjectPath: targetDir, env: registry.env }, package: manifest });
  return { instance, asked: registry.requests };
}

// Run the check with process.exit armed to throw: a check must never exit mid-run.
async function runGuarded(instance) {
  const realExit = process.exit;
  process.exit = (code) => {
    throw new Error(`the version check must never exit (code ${code})`);
  };

  try {
    return await instance.run();
  } finally {
    process.exit = realExit;
  }
}

// <tmp>/brands/x/targets/backend with the package installed as a REAL
// registry-shaped copy under the target's own node_modules
function registryTree(version) {
  const root = mkTmp('omega-backend-check-');
  const targetDir = path.join(root, 'brands', 'x', 'targets', 'backend');
  writeJSON(path.join(targetDir, 'node_modules', PKG, 'package.json'), { name: PKG, version });
  return { targetDir };
}

describe('Setup check: using updated @omega.js/backend (resolution, never the manifest)', () => {
  test('monorepo-checkout-passes-whatever-the-manifest-pins', async (t) => {
    // A monorepo root the way devkit's isMonorepoRoot detects one: named
    // "omega" with a packages/devkit workspace
    const root = mkTmp('omega-backend-check-');
    writeJSON(path.join(root, 'package.json'), { name: 'omega', private: true });
    writeJSON(path.join(root, 'packages', 'devkit', 'package.json'), { name: '@omega.js/devkit' });
    writeJSON(path.join(root, 'packages', 'backend', 'package.json'), { name: PKG, version: '0.52.0' });

    const targetDir = path.join(root, 'brands', 'x', 'targets', 'backend');
    fs.mkdirSync(path.join(targetDir, 'node_modules', '@omega.js'), { recursive: true });
    fs.symlinkSync(path.join(root, 'packages', 'backend'), path.join(targetDir, 'node_modules', PKG), 'dir');

    const { instance, asked } = await makeInstance(t, targetDir, '0.51.0', '0.53.0');
    const result = await runGuarded(instance);

    assert.strictEqual(result, true, 'a resolved monorepo checkout passes even with the manifest pin and the checkout behind latest');
    assert.deepStrictEqual(asked, [], 'the working tree is the version, so no registry is asked');
  });

  test('registry-copy-behind-latest-warns-and-never-installs', async (t) => {
    const { targetDir } = registryTree('0.51.0');
    const { instance, asked } = await makeInstance(t, targetDir, '^0.51.0', '0.52.0');
    const result = await runGuarded(instance);

    assert.strictEqual(result, 'warn', 'behind latest is a warn, never a fail that runs a fix');
    assert.deepStrictEqual(asked, ['/@omega.js%2Fbackend/latest'], 'latest is read once, from the registry npm is set to');
    const warning = instance.getWarning().join('\n');
    assert.match(warning, /0\.51\.0/, 'the warning names the resolved version');
    assert.match(warning, /0\.52\.0/, 'the warning names the latest');
    assert.match(warning, /npx omega update/, 'the warning names the one updater');
    // The rejection, caught as a value so its message is matched below
    const fixError = await instance.fix().then(() => null, (error) => error);
    assert.ok(fixError, 'the check carries no fix of its own');
    assert.match(fixError.message, /No automatic fix/, 'fix() is the BaseTest default, never an install');
  });

  test('registry-copy-at-latest-passes', async (t) => {
    const { targetDir } = registryTree('0.52.0');
    // The manifest pin is stale on purpose: resolution answers, not the pin
    const { instance } = await makeInstance(t, targetDir, '0.40.0', '0.52.0');
    const result = await runGuarded(instance);

    assert.strictEqual(result, true, 'the resolved copy at latest passes');
  });

  test('registry-copy-a-major-behind-prints-the-gap-and-passes', async (t) => {
    // A major gap is a manual upgrade, never an `omega update`: the check
    // says so in red and passes, so a run is not held up by it.
    const { targetDir } = registryTree('0.52.0');
    const { instance } = await makeInstance(t, targetDir, '^0.52.0', '1.0.0');
    const printed = captureConsole(t, ['log', 'warn', 'error']);

    const result = await runGuarded(instance);

    assert.strictEqual(result, true, 'a major gap passes the check');
    assert.match(printed.join('\n'), /1\.0\.0/, `the gap line names the major it is behind: ${printed.join(' | ')}`);
  });

  test('unresolved-package-warns-naming-omega-update', async (t) => {
    const targetDir = path.join(mkTmp('omega-backend-check-'), 'targets', 'backend');
    const { instance } = await makeInstance(t, targetDir, '^0.52.0', '0.52.0');
    const result = await runGuarded(instance);

    assert.strictEqual(result, 'warn', 'nothing resolved is a warn');
    assert.match(instance.getWarning().join('\n'), /npx omega update/, 'the warning names the one updater');
  });
});
