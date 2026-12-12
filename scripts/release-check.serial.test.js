/**
 * The publish rehearsal in the root run: release:check's own function, packing
 * every publishable and installing each tarball, passes. It runs alone, since
 * each pack runs its package's prepare and rewrites that package's dist/.
 * Run: npm test -- scripts/release-check.serial.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, SUITE_DEADLINE } = require('@omega.js/devkit/test');

const { releaseCheck } = require('./release-check.js');

describe('release-check', () => {
  test('release-check: every publishable packs, installs, resolves and scans clean on one version', { timeout: SUITE_DEADLINE }, () => {
    assert.strictEqual(releaseCheck([]), 0, 'release:check passes (its summary above names each failing check)');
  });
});
