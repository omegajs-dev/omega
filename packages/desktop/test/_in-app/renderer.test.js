// Fixture for build/runner/in-app-run.test.js: renderer-layer cases run in the harness page,
// one passing, one failing its Node check, one off plain JSON.

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/desktop/test');

inApp('renderer', ({ test, page }) => {
  test('renderer passes its Node check', () => typeof page.document, (value) => assert.equal(value, 'object'));
  test('renderer fails its Node check', () => ['harness', 'page'], (value) => {
    assert.deepEqual(value, ['harness', 'window']);
  });
  test('renderer returns a Set', () => ({ seen: new Set(['page']) }), (value) => assert.ok(value));
});
