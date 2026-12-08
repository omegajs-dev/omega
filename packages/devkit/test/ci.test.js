/**
 * isCI: the one answer to "is this a CI runner", read by every lane that acts
 * differently there. Real env objects, no process.env.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { isCI } = require('../src/ci.js');

describe('ci', () => {
  test('GITHUB_ACTIONS=true or CI=true is a CI runner (#1027)', () => {
    assert.strictEqual(isCI({ GITHUB_ACTIONS: 'true' }), true);
    assert.strictEqual(isCI({ CI: 'true' }), true);
    assert.strictEqual(isCI({ GITHUB_ACTIONS: 'true', CI: 'true' }), true);
  });

  test('neither variable is a local machine (#1027)', () => {
    assert.strictEqual(isCI({}), false);
    assert.strictEqual(isCI({ HOME: '/Users/dev', NODE_ENV: 'production' }), false);
  });
});
