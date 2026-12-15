/**
 * `fixtureOnly(fixture, { env })`: a framework case's `skip` option. It reads the
 * run's facts, finds the root the run boots at `boot.projectRoot`, and answers
 * false when that root is the fixture or inside it, else the reason naming the root.
 *
 * Run: npm test -- test/runner/fixture-only.test.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');

const { fixtureOnly } = require('@omega.js/devkit/test/fixture-only');
const { RUN_FACTS_ENV, writeRunFacts } = require('@omega.js/devkit/test/run-facts');

// The options carrying an env of its own, which names a facts file whose run boots <projectRoot>, or skips its boot layer when null.
function runBooting(projectRoot) {
  const boot = projectRoot === null ? { skip: 'no app built' } : { projectRoot };
  return { env: { [RUN_FACTS_ENV]: writeRunFacts(mkTmp('devkit-fixture-only-'), { boot }) } };
}

describe('fixtureOnly', () => {
  const fixture = path.join(mkTmp('devkit-fixture-'), 'consumer-app');

  test('a run booting the fixture itself answers false', () => {
    assert.strictEqual(fixtureOnly(fixture, runBooting(fixture)), false);
  });

  test('a run booting a folder inside the fixture answers false', () => {
    assert.strictEqual(fixtureOnly(fixture, runBooting(path.join(fixture, 'packaged', 'chrome', 'raw'))), false);
  });

  test('a run booting another project answers the reason, naming that project', () => {
    const other = path.join(path.dirname(fixture), 'playground');
    assert.strictEqual(
      fixtureOnly(fixture, runBooting(other)),
      `asserts the bundled fixture ${fixture}, and this run boots ${other}`,
    );
  });

  test('a sibling whose name starts with the fixture\'s answers the reason', () => {
    const sibling = `${fixture}-copy`;
    assert.strictEqual(
      fixtureOnly(fixture, runBooting(sibling)),
      `asserts the bundled fixture ${fixture}, and this run boots ${sibling}`,
    );
  });

  test('a run whose boot layer skips answers the reason', () => {
    assert.strictEqual(
      fixtureOnly(fixture, runBooting(null)),
      `asserts the bundled fixture ${fixture}, and this run boots nothing`,
    );
  });
});
