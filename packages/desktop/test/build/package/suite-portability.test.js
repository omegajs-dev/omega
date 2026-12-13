// The framework suite that ships is the framework suite that runs: @omega.js/desktop
// ships `test/` as raw source beside `dist/`, so every require and package-relative
// path in it must land on something the package carries.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');
const { portabilityBreaks } = require('../../../dist/vendor/devkit/test/suite-portability.js');

// It runs the verb on the monorepo's playground brand by design, and skips where that is absent.
const MONOREPO_ONLY = ['build/commands/test/scope.test.js'];

describe('the shipped test suite resolves inside the published package', () => {
  test('every require and path the shipped suite reaches ships with the package', () => {
    assert.deepStrictEqual(portabilityBreaks(path.join(__dirname, '..', '..', '..'), { monorepoOnly: MONOREPO_ONLY }), []);
  });
});
