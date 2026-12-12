/**
 * Test: the framework suite that ships is the framework suite that RUNS.
 * @omega.js/backend ships `test/` as raw source beside `dist/`, so every require and
 * package-relative path in it must land on something the package carries
 * (devkit's portabilityBreaks, the one guard every framework runs).
 *
 * Run (from packages/backend): npm test -- test/boot/suite-portability.test.js
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { portabilityBreaks } = require('../../dist/vendor/devkit/test/suite-portability.js');

// test/runner/ builds scratch targets from the monorepo by design, so it runs only there.
const MONOREPO_ONLY = ['runner'];

describe('The shipped test suite resolves inside the published package', () => {
  test('every require and path the shipped suite reaches ships with the package', () => {
    assert.deepStrictEqual(portabilityBreaks(path.join(__dirname, '..', '..'), { monorepoOnly: MONOREPO_ONLY }), []);
  });
});
