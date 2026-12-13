// Fixture for build/runner/in-app-run.test.js: a main-layer app that ends in its second
// case, after its first case reported and before the third ran.

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/desktop/test');

inApp('main', ({ test }) => {
  test('reported before the end', () => 1, (value) => assert.equal(value, 1));
  test('ends the app', async () => {
    // An empty write's callback runs once every earlier write reached the pipe.
    await new Promise((resolve) => { process.stdout.write('', resolve); });
    require('electron').app.exit(0);
    // app.exit ends the process on a later turn: the case waits for that end and never reports.
    await new Promise(() => {});
  });
  test('cut off by the end', () => 2, (value) => assert.equal(value, 2));
});
