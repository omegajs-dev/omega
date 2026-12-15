/**
 * The monorepo root's run: every end-to-end file, root and brand, runs alone and
 * skips under `OMEGA_SKIP_E2E=1`, the two slow ones state their own limit, and of
 * the brands only the sandbox brand joins the root run.
 * Run: npm test -- scripts/root-run.test.js
 */
const assert = require('node:assert/strict');
const {
  describe, test, findSuites, mkTmp, runKitFixture, marksOf, totals, SUITE_TIMEOUT,
} = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
// The kit's runner reads a file's own limit by this, and its door does not hand it out.
const { fileTimeout } = require(path.join(path.dirname(require.resolve('workkit-core/test')), 'lib', 'suite-timeout.js'));

const ROOT = path.join(__dirname, '..');
const BRANDS = path.join(ROOT, 'brands');
const E2E_DIR = path.join('test', 'e2e');
// The folders whose `test/e2e/` the runner is started over: the root, and each brand that has one.
const E2E_HOMES = [ROOT, ...fs.readdirSync(BRANDS).map((brand) => path.join(BRANDS, brand))]
  .filter((home) => fs.existsSync(path.join(home, E2E_DIR)));

/** A package's `test` script, or undefined when it has none. */
function testScript(dir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return (pkg.scripts || {}).test;
}

/** Every suite under `home`'s `test/e2e/`, its path from `home`. */
const e2eSuites = (home) => findSuites(path.join(home, E2E_DIR)).map((file) => path.relative(home, file));

describe('root-run', () => {
  test('every end-to-end file, root and brand, is a *.serial.test.js', () => {
    assert.ok(E2E_HOMES.includes(path.join(BRANDS, 'sandbox-brand')), `the sandbox brand's e2e folder is listed: ${E2E_HOMES.join(', ')}`);
    const suites = E2E_HOMES.flatMap(e2eSuites);
    assert.deepStrictEqual(suites.filter((file) => !file.endsWith('.serial.test.js')), [], 'each runs alone');
  });

  for (const home of E2E_HOMES) {
    test(`every end-to-end file of ${path.relative(ROOT, home) || 'the root'} skips all its cases under OMEGA_SKIP_E2E=1`, () => {
      // A PATH with no program on it: a file that lost its skip fails here and boots no emulator.
      const env = { OMEGA_SKIP_E2E: '1', OMEGA_SKIP_JOURNEY: '', PATH: mkTmp('omega-root-run-path-') };
      const { status, output } = runKitFixture(home, [E2E_DIR], env);
      assert.deepStrictEqual({ status, ...totals(output) }, { status: 0, passed: 0, failed: 0 }, output);
      for (const file of e2eSuites(home)) {
        const marks = marksOf(output, file);
        assert.ok(marks.length > 0, `${file} lists its cases:\n${output}`);
        assert.deepStrictEqual(marks.filter((mark) => !/^⊘ .*: OMEGA_SKIP_E2E=1$/.test(mark)), [], `${file} skips every case for that reason`);
      }
    });
  }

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
