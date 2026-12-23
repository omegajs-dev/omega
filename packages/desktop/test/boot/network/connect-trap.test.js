// Boot-layer connect trap: the built app a normal run boots has the trap armed in its
// main process, so no Node connection of the app's own reaches any host but this
// machine. What the armed trap refuses is test/main/runtime/offline.test.js's.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('the booted app\'s connect trap', { skip: process.env.TEST_EXTENDED_MODE ? 'extended mode reaches real hosts' : false }, () => {
  inApp('boot', ({ test }) => {
    test('is armed in the main process on a normal run', async () => globalThis.__omegaConnectTrap?.installed,
      (installed) => assert.strictEqual(installed, true));
  });
});
