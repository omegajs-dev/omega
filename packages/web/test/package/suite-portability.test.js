/**
 * The framework suite that ships is the framework suite that runs: @omega.js/web
 * ships `test/` as raw source beside `dist/`, so every require and package-relative
 * path in it must land on something the package carries.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { portabilityBreaks } = require('../../dist/vendor/devkit/test/suite-portability.js');

// What a file reads that web never ships, so what needs it runs in the monorepo and is left out
// elsewhere: the backend package's Firestore rules, Eleventy's dev server, the playground's forms.
const MONOREPO_ONLY = ['lib/framework-rules.js', 'lib/_dev-server.js', 'pages/forms-guard.test.js'];

describe('the shipped test suite resolves inside the published package', () => {
  test('every require and path the shipped suite reaches ships with the package', () => {
    assert.deepStrictEqual(portabilityBreaks(path.join(__dirname, '..', '..'), { monorepoOnly: MONOREPO_ONLY }), []);
  });
});
