/**
 * The brand root's test door, `@omega.js/manager/test`, as a brand installs it:
 * the packed manager and its declared dependencies, no devkit in reach. A suite
 * under the brand's `test/e2e/` loads its cases and the end-to-end harness from it.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, writeLinkedTree, runKitFixture, runOk, marked, SPAWN_TIMEOUT,
} = require('@omega.js/devkit/test');
const { resolvePackageDir } = require('@omega.js/devkit/local');

const MANAGER = path.join(__dirname, '..', '..');

const E2E_SUITE = `const assert = require('node:assert/strict');
const { describe, test, steps, E2eHarness, E2E_CASE_TIMEOUT, e2eSkipReason, callPage } = require('@omega.js/manager/test');

describe('the brand suite', { skip: e2eSkipReason({}) }, () => {
  test('finds no devkit', () => {
    assert.throws(() => require.resolve('@omega.js/devkit'), { code: 'MODULE_NOT_FOUND' });
  });

  test('has the cases and the harness', { timeout: E2E_CASE_TIMEOUT }, () => {
    assert.ok(new E2eHarness(process.cwd()) instanceof E2eHarness);
    assert.equal(typeof callPage, 'function');
    assert.equal(typeof steps(), 'function');
  });
});
`;

/**
 * A brand root with the manager unpacked from its own tarball, each dependency it declares linked beside it.
 * @returns {string} The brand root.
 */
function packedBrand() {
  const { dependencies } = JSON.parse(fs.readFileSync(path.join(MANAGER, 'package.json'), 'utf8'));
  const links = Object.fromEntries(Object.keys(dependencies).map((name) => [name, resolvePackageDir(name, MANAGER)]));
  const root = writeLinkedTree({
    'package.json': JSON.stringify({ name: 'packed-brand', private: true }),
    'test/e2e/door.serial.test.js': E2E_SUITE,
  }, 'omega-manager-door-', links);

  // The prepared dist is packed as it stands: the pack's own prepare would rebuild it under the other suites.
  const tarball = runOk('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', root], { cwd: MANAGER }).trim().split('\n').pop();
  runOk('tar', ['-xzf', tarball], { cwd: root });
  fs.renameSync(path.join(root, 'package'), path.join(root, 'node_modules', '@omega.js', 'manager'));
  return root;
}

describe('the brand root\'s test door', () => {
  test('a packed manager with no devkit in reach gives a test/e2e suite its cases and the harness', { timeout: SPAWN_TIMEOUT * 2 }, () => {
    const { status, output } = runKitFixture(packedBrand(), ['test/e2e']);

    assert.equal(status, 0, output);
    assert.ok(marked(output, '✓', 'finds no devkit'), output);
    assert.ok(marked(output, '✓', 'has the cases and the harness'), output);
  });
});
