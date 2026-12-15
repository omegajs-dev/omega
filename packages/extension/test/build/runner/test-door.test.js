// The extension test door in Node: every devkit door export passes through as it
// is but the case and hook words skipMissingApp wraps, and the door adds its own words.
// Its fixtureOnly() answers false on a run booting the bundled fixture extension,
// and the reason on a run booting any other project.

const assert = require('node:assert/strict');
const path = require('node:path');
const door = require('@omega.js/extension/test');
const devkit = require('../../../dist/vendor/devkit/test/index.mjs');
const { RUN_FACTS_ENV, writeRunFacts } = require('../../../dist/vendor/devkit/test/run-facts.js');
const { FIXTURE_PROJECT } = require('../../../dist/test/runners/boot-app.js');

const { describe, test, mkTmp, fixtureOnly } = door;

// The options naming a run that boots <projectRoot>: an env of its own, and its facts file.
function runBooting(projectRoot) {
  return { env: { [RUN_FACTS_ENV]: writeRunFacts(mkTmp('extension-fixture-only-'), { boot: { projectRoot } }) } };
}

describe('the extension test door', () => {
  test('passes on every devkit door export as it is but the wrapped words, and adds its own', () => {
    const changed = Object.keys(devkit).filter((name) => door[name] !== devkit[name]).sort();
    const added = Object.keys(door).filter((name) => !(name in devkit)).sort();
    assert.deepStrictEqual(changed, ['before', 'beforeEach', 'it', 'test']);
    assert.deepStrictEqual(added, ['callPage', 'evaluateInWorker', 'extension', 'fixtureOnly', 'inApp']);
  });

  test('fixtureOnly() answers false on a run booting the bundled fixture extension', () => {
    assert.strictEqual(fixtureOnly(runBooting(FIXTURE_PROJECT)), false);
  });

  test('fixtureOnly() answers the reason on a run booting another project', () => {
    const other = path.join(mkTmp('extension-fixture-only-'), 'playground');
    assert.strictEqual(fixtureOnly(runBooting(other)), `asserts the bundled fixture ${FIXTURE_PROJECT}, and this run boots ${other}`);
  });
});
