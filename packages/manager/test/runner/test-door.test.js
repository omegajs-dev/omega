/**
 * The brand root's test door, `@omega.js/manager/test`, as a brand installs it:
 * the packed manager and its declared dependencies, no devkit in reach. A suite
 * under the brand's `test/e2e/` loads its cases and the end-to-end harness from it.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, runKitFixture, marked, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { packedBrand } = require('@omega.js/devkit/test/packed-brand');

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

describe('the brand root\'s test door', () => {
  test('a packed manager with no devkit in reach gives a test/e2e suite its cases and the harness', { timeout: SPAWN_TIMEOUT * 2 }, () => {
    const brand = packedBrand({
      'package.json': JSON.stringify({ name: 'packed-brand', private: true }),
      'test/e2e/door.serial.test.js': E2E_SUITE,
    }, 'omega-manager-door-', [MANAGER]);
    const { status, output } = runKitFixture(brand, ['test/e2e']);

    assert.equal(status, 0, output);
    assert.ok(marked(output, '✓', 'finds no devkit'), output);
    assert.ok(marked(output, '✓', 'has the cases and the harness'), output);
  });
});
