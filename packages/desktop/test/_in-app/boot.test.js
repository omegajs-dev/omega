// Fixture for build/runner/in-app-run.test.js: boot-layer cases run in the booted app's main
// process, one passing, one failing its Node check, one off plain JSON.

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/desktop/test');

inApp('boot', ({ test, omega }) => {
  test('boot passes its Node check', () => omega._initialized, (value) => assert.equal(value, true));
  test('boot fails its Node check', () => ({ booted: 'staged app' }), (value) => {
    assert.deepEqual(value, { booted: 'project dist' });
  });
  test('boot returns a function', () => ({ steps: ['build', () => 'boot'] }), (value) => assert.ok(value));
});
