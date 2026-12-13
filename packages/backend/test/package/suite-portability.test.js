/**
 * Test: the framework suite that ships is the framework suite that RUNS.
 * @omega.js/backend ships `test/` as raw source beside `dist/`, so every require and
 * package-relative path in it must land on something the package carries
 * (devkit's portabilityBreaks, the one guard every framework runs).
 *
 * Run (from packages/backend): npm test -- test/package/suite-portability.test.js
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { portabilityBreaks } = require('../../dist/vendor/devkit/test/suite-portability.js');

// The scratch-target helper builds its targets from the monorepo by design, so the
// suites that take it run only there. It is the one file reading outside the package.
const MONOREPO_ONLY = ['lib/_backend-target.js'];

describe('The shipped test suite resolves inside the published package', () => {
  test('every require and path the shipped suite reaches ships with the package', () => {
    assert.deepStrictEqual(portabilityBreaks(path.join(__dirname, '..', '..'), { monorepoOnly: MONOREPO_ONLY }), []);
  });
});
