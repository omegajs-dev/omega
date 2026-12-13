// Fixture for build/runner/in-app-run.test.js: a renderer page whose second case asks
// main to crash its renderer for real, once the first case's line has left the page.

const assert = require('node:assert/strict');
const { inApp } = require('@omega.js/desktop/test');

inApp('renderer', ({ test, page, waitFor }) => {
  test('reported before the crash', () => 1, (value) => assert.equal(value, 1));
  test('crashes its renderer', async () => {
    // The harness collects the page's queued lines on a poll: crash only once the first is out.
    await waitFor(() => page.__omegaTestLines.length === 0, { interval: 10 });
    page.desktop.ipc.invoke('desktop:__test:crash-renderer');
    await new Promise(() => {});
  });
  test('cut off by the crash', () => 2, (value) => assert.equal(value, 2));
});
