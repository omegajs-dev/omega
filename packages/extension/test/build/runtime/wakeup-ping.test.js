// Build-layer pin for the extension's wakeup ping: every surface opens by calling
// syncWithBackground(), whose first backend call lands on a function cold on the
// first surface a user opens, so the ping goes out before the auth settle and the
// cold start burns down while Firebase comes up. auth-helpers.js is transport-free
// (it takes the page context's omega as an argument), so this imports the REAL
// function rather than pinning its source.

const path = require('path');
const { pathToFileURL } = require('url');

const { WAKEUP_ROUTE } = require('@omega.js/client/modules/request.js');
const { AccountHolder } = require('../../../dist/vendor/account/index.js');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');

const AUTH_HELPERS = pathToFileURL(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'auth-helpers.js')).href;

// A page context's omega: its request layer, its auth and its messenger, with
// everything the sync touches recorded in the order it happened. Its auth is the
// real account holder, whose person is on their way until the case calls `land()`.
function makeContext() {
  const requests = [];
  const timeline = [];
  const told = [];
  const auth = Object.assign(new AccountHolder(), { setSignInWaiting() {} });
  const land = auth.begin({ uid: 'ada', email: 'ada@brand.test' });

  return {
    requests,
    timeline,
    told,
    land() {
      timeline.push('account');
      land({ document: {} });
    },
    context: {
      request: async (url, options = {}) => {
        requests.push({ url, options });
        timeline.push(options.wakeup ? 'wakeup' : url);
      },
      auth,
      messenger: {
        send: async ({ command, payload }) => {
          timeline.push(command);
          told.push(payload.uid);
          return { needsSync: false, signInWaiting: false };
        },
      },
    },
  };
}

describe('wakeup ping: a surface warms the backend before it waits on auth', () => {
  const step = steps();

  test('syncWithBackground fires exactly one wakeup, aimed at the shared route', step(async () => {
    const { syncWithBackground } = await import(AUTH_HELPERS);
    const { context, requests, land } = makeContext();

    const synced = syncWithBackground(context);
    land();
    await synced;

    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].url, WAKEUP_ROUTE);
    assert.strictEqual(requests[0].options.wakeup, true);
  }));

  test('the ping goes out BEFORE the account lands, and background is told who the page holds once it has', step(async () => {
    const { syncWithBackground } = await import(AUTH_HELPERS);
    const { context, timeline, told, land } = makeContext();

    const synced = syncWithBackground(context);
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.deepStrictEqual(timeline, ['wakeup']);
    land();
    await synced;

    assert.deepStrictEqual(timeline, ['wakeup', 'account', 'omega:syncAuth']);
    assert.deepStrictEqual(told, ['ada']);
  }));
});
