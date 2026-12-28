// Boot two-road test: every link trip of devkit's one list, played on the built fixture app
// in real Electron launches. macOS's road sends Electron's own `open-url` at each moment; the
// road of Windows and Linux is the app's start line, then a real second launch. That the
// system itself hands the app the link is checked by hand, on a packaged app.
// These cases run in Node (test/lib/_link-app.js): each has an app and a data folder of its own.

const assert = require('node:assert/strict');
const { describe, test, fixtureOnly, suiteTimeout } = require('@omega.js/desktop/test');
const { LINK_TRIPS, playLinkTrip } = require('../../../dist/vendor/devkit/test/link-trips.js');
const { linkApp, openUrlRoad, launchRoad, BRAND_ID } = require('../../lib/_link-app.js');

// Close to 50 launches, which a busy machine can take past the kit's 10 minutes for a file.
suiteTimeout(1_200_000);

const USER = { name: 'user', on: 'user/:id' };

// The route that ran, and the link it was handed.
const heardBy = (app) => app.heard().map(({ by, url }) => ({ by, url }));

// Only the fixture holds the switch that adds the routes and sends the links.
describe('links into the built app', { skip: fixtureOnly() }, () => {
  for (const trip of LINK_TRIPS) {
    test(`open-url: ${trip.name}`, (t) => playLinkTrip(trip, openUrlRoad(t)));
    test(`launches: ${trip.name}`, (t) => playLinkTrip(trip, launchRoad(t)));
  }

  const LINK = `${BRAND_ID}://user/1`;
  const OPENED = {
    'on the app\'s start line': (t) => linkApp(t, { routes: [USER] }, { argv: [LINK] }),
    'as an open-url before the start': (t) => linkApp(t, { routes: [USER], sends: { before: [LINK] } }),
  };
  for (const [how, open] of Object.entries(OPENED)) {
    test(`a link that comes ${how} reaches its route, and the app knows that a link opened it`, async (t) => {
      const app = open(t);

      const { fromLink, coldUrl } = await app.reached('started');

      assert.deepStrictEqual(heardBy(app), [{ by: 'user', url: LINK }]);
      assert.deepStrictEqual({ fromLink, coldUrl }, { fromLink: true, coldUrl: LINK });
    });
  }

  // The app makes that window in its `.then()`, hidden, as every brand does in a hidden start.
  test('a link that opens the app brings up the main window the app made hidden', async (t) => {
    const app = linkApp(t, { routes: [USER] }, { argv: [LINK], windowless: false });

    await app.reached('window up');
    await app.reached('started');

    assert.deepStrictEqual(heardBy(app), [{ by: 'user', url: LINK }]);
  });

  // Signed in before auth has started, the token would be lost.
  test('a sign-in link that opens the app reaches auth once auth has started', async (t) => {
    const app = linkApp(t, {}, { argv: [`${BRAND_ID}://auth/token?authToken=a-token`] });

    await app.reached('started');

    assert.deepStrictEqual(app.heard(), [{ by: 'omega', link: `${BRAND_ID}://auth/token?authToken=a-token`, authUp: true }]);
  });

  // A brand adds its routes once initialize() has resolved, as the starter file does.
  test('a second launch with a link while the first still starts reaches the route the app adds once it has started', async (t) => {
    const app = linkApp(t, { holds: 1, late: [[USER]] });

    await app.reached('held');
    await app.again([LINK]);
    await app.reached('started');

    assert.deepStrictEqual(heardBy(app), [{ by: 'user', url: LINK }]);
  });

  test('a link of an extra type the brand lists under `protocols` reaches its route, on the start line and with a second launch', async (t) => {
    const app = linkApp(t, {
      routes: [USER],
      protocols: [{ name: 'Fixture Files', schemes: ['fixture-files'] }],
    }, { argv: ['fixture-files://user/1'] });

    await app.reached('started');
    await app.again(['fixture-files://user/2']);
    await app.reached('second launch');

    assert.deepStrictEqual(heardBy(app), [{ by: 'user', url: 'fixture-files://user/1' }, { by: 'user', url: 'fixture-files://user/2' }]);
  });
});
