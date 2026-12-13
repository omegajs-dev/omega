// Fixture for build/runner/in-app-run.test.js: main-layer cases whose run part runs in the
// app and whose check runs in Node, one passing, one failing, one off plain JSON.

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/desktop/test');

inApp('main', ({ test, omega }) => {
  test('main passes its Node check', () => omega._initialized, (value) => assert.equal(value, true));
  test('main fails its Node check', () => ({ windows: 1, tray: 'on' }), (value) => {
    assert.deepEqual(value, { windows: 2, tray: 'on' });
  });
  test('main returns a Map', () => ({ found: { byId: new Map() } }), (value) => assert.ok(value));
});
