// Fixture for build/runner/in-app-run.test.js: a renderer page run whose `after` hook throws
// once its one case has reported.

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/desktop/test');

inApp('renderer', ({ test, after }) => {
  after(() => {
    throw new Error('the page after hook broke');
  });
  test('reported before the hook', () => 1, (value) => assert.equal(value, 1));
});
