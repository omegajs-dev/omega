/**
 * The monorepo root's run: the root `test` script is the kit's runner one package
 * at a time, every end-to-end file runs alone and skips by the one rule, and of
 * the brands only the sandbox brand joins the root run.
 * Run: npm test -- scripts/root-run.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, findSuites, SUITE_TIMEOUT } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
// The kit's runner reads a file's own limit by this, and its door does not hand it out.
const { fileTimeout } = require(path.join(path.dirname(require.resolve('workkit-core/test')), 'lib', 'suite-timeout.js'));

const ROOT = path.join(__dirname, '..');
const BRANDS = path.join(ROOT, 'brands');

/** A package's `test` script, or undefined when it has none. */
function testScript(dir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return (pkg.scripts || {}).test;
}

/** Every suite under the root's and each brand's `test/e2e/`, repo-relative. */
function e2eSuites() {
  const folders = [path.join(ROOT, 'test', 'e2e')];
  for (const brand of fs.readdirSync(BRANDS)) {
    const folder = path.join(BRANDS, brand, 'test', 'e2e');
    if (fs.existsSync(folder)) folders.push(folder);
  }
  return folders.flatMap((folder) => findSuites(folder)).map((file) => path.relative(ROOT, file));
}

describe('root-run', () => {
  test('the root test script is the kit\'s runner at pool width 1, with no timeout of its own', () => {
    assert.strictEqual(testScript(ROOT), 'workkit test --pool=1');
  });

  test('every end-to-end file, root and brand, is a *.serial.test.js', () => {
    const suites = e2eSuites();
    assert.ok(suites.some((file) => file.startsWith('brands/')), `a brand's e2e file is listed: ${suites.join(', ')}`);
    assert.deepStrictEqual(suites.filter((file) => !file.endsWith('.serial.test.js')), [], 'each runs alone');
  });

  test('every end-to-end file takes its skip from e2eSkipReason', () => {
    const imports = /\{[^}]*\be2eSkipReason\b[^}]*\}\s*=\s*require\('@omega\.js\/(devkit\/test\/e2e-harness|manager\/test)'\)/;
    const unruled = e2eSuites().filter((file) => {
      const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
      return !imports.test(source) || !/\be2eSkipReason\((process\.)?env\)/.test(source);
    });
    assert.deepStrictEqual(unruled, [], 'each imports e2eSkipReason from the harness or the brand root\'s door and calls it on the environment');
  });

  test('the two slow end-to-end files each state a limit above the kit\'s own', () => {
    for (const file of ['desktop-auth', 'journey']) {
      const { timeout, error } = fileTimeout(fs.readFileSync(path.join(ROOT, 'test', 'e2e', `${file}.serial.test.js`), 'utf8'));
      assert.strictEqual(error, null, file);
      assert.ok(timeout > SUITE_TIMEOUT, `${file} states ${timeout} ms, over the kit's ${SUITE_TIMEOUT}`);
    }
  });

  test('of the brands, only the sandbox brand has a test script, a bare omega test', () => {
    assert.strictEqual(testScript(path.join(BRANDS, 'sandbox-brand')), 'omega test');
    for (const brand of ['playground-omega', 'newsflash-brand', 'naked-brand']) {
      assert.strictEqual(testScript(path.join(BRANDS, brand)), undefined, `${brand} never joins the root run`);
    }
  });
});
