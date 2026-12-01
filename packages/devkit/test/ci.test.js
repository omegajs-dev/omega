/**
 * isCI: the one answer to "is this a CI runner", read by every lane that acts
 * differently there. Real env objects, no process.env.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { isCI } = require('../src/ci.js');

describe('ci', () => {
  test('GITHUB_ACTIONS=true or CI=true is a CI runner (#1027)', () => {
    expect(isCI({ GITHUB_ACTIONS: 'true' })).toBe(true);
    expect(isCI({ CI: 'true' })).toBe(true);
    expect(isCI({ GITHUB_ACTIONS: 'true', CI: 'true' })).toBe(true);
  });

  test('neither variable is a local machine (#1027)', () => {
    expect(isCI({})).toBe(false);
    expect(isCI({ HOME: '/Users/dev', NODE_ENV: 'production' })).toBe(false);
  });
});
