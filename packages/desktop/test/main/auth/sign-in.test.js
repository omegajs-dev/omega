// Main-process tests for `omega.auth.signIn()` and `omega.auth.finishSignIn(url)`: devkit's one
// list of sign-in trips over the app's real local server, storage and `auth/token` route, then
// what is the desktop's own. Two ends are stood in (test/lib/_sign-in-app.js): the browser that
// would open on the developer's screen, and Google's answer to a token, which the root desktop
// auth lane gets for real. An app launched by its answer is test/boot/auth/sign-in-launch.test.js.

const { app: electronApp } = require('electron');
const http = require('node:http');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { SIGN_IN_TRIPS, playTrip, answerOf } = require('../../../dist/vendor/devkit/test/sign-in-trips.js');
const { applyEnv } = require('../../../dist/vendor/devkit/test/with-env.js');
const { withSignIn, get } = require('../../lib/_sign-in-app.js');

// What a link brings back.
const broughtBy = (link) => {
  const { searchParams } = new URL(link);
  return { state: searchParams.get('state'), authToken: searchParams.get('authToken') };
};

describe('sign-in (main)', () => {
  inApp('main', ({ test, thrownBy, waitFor, omega }) => {
    for (const trip of SIGN_IN_TRIPS) {
      test(trip.name, () => withSignIn({ omega, waitFor }, (app) => playTrip(trip, app)));
    }

    test('the answer of a development run comes to one server of the app\'s own on 127.0.0.1 and goes through the auth/token route', () => (
      withSignIn({ omega, waitFor }, async (app) => {
        const routed = [];
        const off = omega.deepLink.on('auth/token', ({ url }) => { routed.push(url); });
        try {
          const answer = answerOf(await app.press(), { token: 'token-1' });
          const lost = await get(new URL('/favicon.ico', answer));
          const answered = await app.bring(answer);
          const next = answerOf(await app.press());
          return { answer, next, lost: lost.status, answered: answered.status, routed, tokens: app.signedIn() };
        } finally {
          off();
        }
      })
    ), ({ answer, next, lost, answered, routed, tokens }) => {
      const { protocol, hostname, pathname, port } = new URL(answer);
      assert.deepStrictEqual({ protocol, hostname, pathname }, { protocol: 'http:', hostname: '127.0.0.1', pathname: '/auth/token' });
      assert.deepStrictEqual({ lost, answered }, { lost: 404, answered: 200 });
      assert.deepStrictEqual(routed.map(broughtBy), [broughtBy(answer)]);
      assert.deepStrictEqual(tokens, ['token-1']);
      assert.strictEqual(new URL(next).port, port, 'a second start uses the same server');
    });

    // Firebase takes its time to end a session, and nothing makes a brand's code wait for it.
    test('a sign-in started while a sign-out still runs is a new one: its answer signs in', () => (
      withSignIn({ omega, waitFor }, async (app) => {
        await app.bring(answerOf(await app.press(), { token: 'token-1' }));

        const signedOut = omega.auth.signOut();
        const opened = await app.press();
        await signedOut;
        await app.bring(answerOf(opened, { token: 'token-2' }));
        return app.signedIn();
      })
    ), (tokens) => assert.deepStrictEqual(tokens, ['token-1', 'token-2']));

    test('a server that did not start fails that one sign-in, and the next press starts it', () => (
      withSignIn({ omega, waitFor }, async (app) => {
        await app.restart();   // an app whose server is not up yet
        const { listen } = http.Server.prototype;
        http.Server.prototype.listen = function listenNowhere() {
          setImmediate(() => this.emit('error', new Error('no port is free')));
          return this;
        };
        let failed;
        try { failed = await thrownBy(() => omega.auth.signIn()); } finally { http.Server.prototype.listen = listen; }

        const answer = answerOf(await app.press());
        return { failed, answered: (await get(answer)).status };
      })
    ), ({ failed, answered }) => {
      assert.match(failed, /no port is free/);
      assert.strictEqual(answered, 200);
    });

    // Handed over by itself: a link that brings an answer shows the window too, whatever it holds.
    test('an accepted answer brings the hidden main window up, a refused one leaves it hidden', () => (
      withSignIn({ omega, waitFor }, async (app) => {
        const win = await omega.windows.create('main', { show: false });
        try {
          const opened = await app.press();
          const refused = await omega.auth.finishSignIn(answerOf(opened, { token: 'token-1', state: 'another-value' }));
          const afterRefused = win.isVisible();
          const accepted = await omega.auth.finishSignIn(answerOf(opened, { token: 'token-2' }));
          return { refused, afterRefused, accepted, afterAccepted: await waitFor(() => win.isVisible()) };
        } finally {
          win.destroy();
        }
      })
    ), (value) => assert.deepStrictEqual(value, { refused: false, afterRefused: false, accepted: true, afterAccepted: true }));

    test('a brand\'s own auth/token route that sets ctx.handled keeps omega from signing in, and can hand the address on itself', () => (
      withSignIn({ omega, waitFor }, async (app) => {
        let taken = null;
        const off = omega.deepLink.on('auth/token', (ctx) => {
          taken = ctx.url;
          ctx.handled = true;
        });
        try {
          omega.deepLink.dispatch(app.link(answerOf(await app.press(), { token: 'token-1' })));
          const byOmega = app.signedIn();
          const accepted = await omega.auth.finishSignIn(taken);
          return { byOmega, accepted, tokens: app.signedIn() };
        } finally {
          off();
        }
      })
    ), (value) => assert.deepStrictEqual(value, { byOmega: [], accepted: true, tokens: ['token-1'] }));
  });

  // An app of its own: the lane is the process's, named here for good. Its site stands under a
  // path, omega's default address for a brand with no domain.
  inApp('main', ({ test, before, waitFor, omega }) => {
    before(() => { applyEnv({ OMEGA_ENVIRONMENT: 'production' }); });

    test('the answer of a packaged app comes to <brand.id>://auth/token with the value on it, and that link signs in', async () => {
      const { brand } = omega.config;
      const own = brand.url;
      brand.url = 'https://owner.github.io/repo';
      try {
        return await withSignIn({ omega, waitFor }, async (app) => {
          const opened = await app.press();
          const answer = answerOf(opened, { token: 'token-1' });
          electronApp.emit('open-url', { preventDefault() {} }, answer);
          await waitFor(() => app.signedIn().length > 0);
          return { opened, answer, comesTo: app.comesTo, tokens: app.signedIn() };
        });
      } finally {
        brand.url = own;
      }
    }, ({ opened, answer, comesTo, tokens }) => {
      assert.strictEqual(opened.split('?')[0], 'https://owner.github.io/repo/signin');
      assert.strictEqual(new URL(opened).searchParams.get('returnUrl').split('?')[0], 'https://owner.github.io/repo/token');
      assert.strictEqual(answer.split('?')[0], comesTo);
      assert.ok(broughtBy(answer).state, 'the value is on the answer');
      assert.deepStrictEqual(tokens, ['token-1']);
    });
  });
});
