/**
 * Every test door loads both ways: an ES suite in a project the package is linked
 * into, as a brand has it, imports the door's words by name and gets the functions
 * `require()` gives, under the same set of names, with no Node warning about a
 * package that names no module type. The published packages are read as built.
 *
 * Run: npm test -- test/runner/door/module-forms.test.js
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { SPAWN_TIMEOUT, CASE_TIMEOUT, SUITE_TIMEOUT } = require('workkit-core/test');
const { describe, test, writeLinkedTree, verbEnv, run } = require('@omega.js/devkit/test');

const PACKAGES = path.join(__dirname, '..', '..', '..', '..');

// The kit's timeouts, in ms, read from the kit itself: every door passes each on, never a value of its own.
const KIT_TIMEOUTS = { SPAWN_TIMEOUT, CASE_TIMEOUT, SUITE_TIMEOUT };

// Each door's package, and the words it adds to the kit's: named in full, since a suite imports each by name.
const DOORS = {
  devkit: ['steps', 'assertSuccess', 'assertError', 'happensWithin', 'withEnv', 'runTestVerb', 'VERB_TIMEOUT', 'VERB_CASE_TIMEOUT'],
  web: ['steps', 'require', 'loadModule', 'smokeCases'],
  backend: ['steps', 'emulator', 'LANE_ENV'],
  desktop: ['steps', 'inApp', 'secondLaunch', 'fixtureOnly'],
  extension: ['steps', 'inApp', 'extension', 'fixtureOnly', 'callPage', 'evaluateInWorker'],
  manager: ['steps', 'E2eHarness', 'E2E_CASE_TIMEOUT', 'e2eSkipReason', 'callPage', 'discoverTargets', 'resolveLocalBin', 'resolveDevTarget'],
};

// An ES suite on <door>, its one case checking what `import` gave against what `require()` gives.
const esSuite = (door, words) => `
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as whole from '${door}';
import { describe, test, ${words.map((word) => `${word} as ${word}_`).join(', ')} } from '${door}';

const imported = { describe, test, ${words.map((word) => `${word}: ${word}_`).join(', ')} };
const required = createRequire(import.meta.url)('${door}');

describe('the door', () => {
  test('gives import and require the same words', () => {
    for (const [word, value] of Object.entries(imported)) {
      assert.notEqual(value, undefined, word);
      assert.equal(value, required[word], word);
    }
    assert.deepEqual(Object.keys(whole).sort(), Object.keys(required).sort());
    console.log('the case ran');
  });

  test('gives the kit its timeout words, each in ms, and no deadline', () => {
    const { SPAWN_TIMEOUT, CASE_TIMEOUT, SUITE_TIMEOUT } = whole;
    assert.deepEqual({ SPAWN_TIMEOUT, CASE_TIMEOUT, SUITE_TIMEOUT }, ${JSON.stringify(KIT_TIMEOUTS)});
    assert.equal(typeof whole.suiteTimeout, 'function');
    assert.deepEqual(Object.keys(whole).filter((word) => /deadline/i.test(word)), []);
    console.log('the timeouts case ran');
  });
});
`;

describe('a test door in an ES suite', () => {
  for (const [name, words] of Object.entries(DOORS)) {
    test(`@omega.js/${name}/test gives by import what it gives by require, the kit's timeouts among them, with no module type warning`, () => {
      const door = `@omega.js/${name}`;
      const root = writeLinkedTree({
        'package.json': JSON.stringify({ name: 'es-suite-project', private: true }),
        'door.test.mjs': esSuite(`${door}/test`, words),
      }, 'omega-door-es-', { [door]: path.join(PACKAGES, name) });
      const { status, output } = run(process.execPath, ['door.test.mjs'], { cwd: root, env: verbEnv() });

      assert.equal(status, 0, output);
      assert.ok(output.includes('the case ran') && output.includes('the timeouts case ran'), output);
      assert.ok(!output.includes('MODULE_TYPELESS_PACKAGE_JSON'), output);
    });
  }
});
