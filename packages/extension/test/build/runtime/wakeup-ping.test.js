// Build-layer pin for the extension's wakeup ping: every surface opens by calling
// syncWithBackground(), whose first backend call lands on a function cold on the
// first surface a user opens, so the ping goes out before the auth settle and the
// cold start burns down while Firebase comes up. auth-helpers.js is transport-free
// (it takes the page context's omega as an argument), so this imports the REAL
// function rather than pinning its source.

const path = require('path');
const { pathToFileURL } = require('url');

const { WAKEUP_ROUTE } = require('@omega.js/client/modules/request.js');
const { User } = require('../../../dist/vendor/account/index.js');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');

const AUTH_HELPERS = pathToFileURL(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'auth-helpers.js')).href;

// A page context's omega: its request layer, its auth and its messenger, with
// everything the sync touches recorded in the order it happened. The auth
// settles as the real signed-out `User` the client lands.
function makeContext({ needsSync = false } = {}) {
  const requests = [];
  const timeline = [];

  return {
    requests,
    timeline,
    context: {
      request: async (url, options = {}) => {
        requests.push({ url, options });
        timeline.push(options.wakeup ? 'wakeup' : url);
      },
      auth: {
        listen: (options, callback) => {
          timeline.push('auth-settle');
          callback({ user: new User(), denied: false, stale: false });
        },
        setSignInWaiting: () => {},
      },
      messenger: {
        send: async (message) => {
          timeline.push(message.command);
          return { needsSync, signInWaiting: false };
        },
      },
    },
  };
}

describe('wakeup ping: a surface warms the backend before it waits on auth', () => {
  const step = steps();

  test('syncWithBackground fires exactly one wakeup, aimed at the shared route', step(async () => {
    const { syncWithBackground } = await import(AUTH_HELPERS);
    const { context, requests } = makeContext();

    await syncWithBackground(context);

    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].url, WAKEUP_ROUTE);
    assert.strictEqual(requests[0].options.wakeup, true);
  }));

  test('the ping goes out BEFORE the auth settle and the background round trip', step(async () => {
    const { syncWithBackground } = await import(AUTH_HELPERS);
    const { context, timeline } = makeContext();

    await syncWithBackground(context);

    assert.strictEqual(timeline[0], 'wakeup');
    assert.strictEqual(timeline[1], 'auth-settle');
    assert.strictEqual(timeline[2], 'omega:syncAuth');
  }));
});
