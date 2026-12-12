// The standalone form of a suite naming a view: one case, no `describe`. It runs
// in the project's own built page like the suite form beside it, and a
// `--filter` matching its name keeps it.

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/extension/test');

inApp('boot', { view: 'popup' }, ({ test }) => {
  test('boot/project-view-standalone: a standalone suite naming a view opens the project\'s built page', async () => {
    return location.pathname;
  }, (value) => assert.strictEqual(value, '/views/popup/index.html'));
});
