// Fixture for build/in-app-run.test.js: a main-layer case that never settles, so
// the app prints no case event until its idle budget ends it.

const { inApp } = require('@omega.js/desktop/test');

inApp('main', ({ test }) => {
  test('never reports', () => new Promise(() => {}));
});
