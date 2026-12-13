// Fixture for build/runner/in-app-run.test.js: a main-layer call whose `before` hook never
// settles, so the app prints no case event until its idle budget ends it.

const { inApp } = require('@omega.js/desktop/test');

inApp('main', ({ test, before }) => {
  before(() => new Promise(() => {}));
  test('never reports', { timeout: 1000 }, () => {});
});
