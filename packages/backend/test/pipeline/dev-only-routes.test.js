/**
 * Test: the development-only route folder gate
 *
 * `routes/test/*` exists to exercise the framework — it echoes the settings
 * engine, increments a usage counter, reflects a redirect, resets a seeded
 * persona — and none of it belongs at a production URL. ONE guard in
 * the request pipeline covers the whole folder, so a NEW test route is gated the
 * day it lands instead of the day somebody remembers to copy a guard.
 *
 * The decision is pure (route name + environment), so it runs here directly
 * with the REAL omega resolving the environment — nothing is hand-rolled.
 * The wiring half is proven by the emulator itself: every `test/routes/test/*`
 * suite still round-trips green, which is the "still serves under the
 * emulator" leg.
 */
const fs = require('fs');
const path = require('path');
const pipeline = require('../../dist/omega/pipeline.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, withEnv } = require('@omega.js/backend/test');

const { isDevOnlyRouteBlocked, isRouteOutsideRoutesDir, DEV_ONLY_ROUTE_FOLDER } = pipeline;

const ROUTES_DIR = path.resolve(__dirname, '../../dist/omega/routes');

// Every route the framework ships in the dev-only folder, read off DISK rather
// than listed here — a route added tomorrow joins this test automatically.
function listDevOnlyRoutes() {
  const dir = path.join(ROUTES_DIR, DEV_ONLY_ROUTE_FOLDER);
  const names = [];

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      names.push(`${DEV_ONLY_ROUTE_FOLDER}/${entry.name}`);
    } else if (entry.name === 'index.js') {
      names.push(DEV_ONLY_ROUTE_FOLDER);
    }
  }

  return names;
}

// `OMEGA_ENVIRONMENT` is getEnvironment()'s only input: each case clears the
// lot for a clean slate (as test/runtime/environment.test.js does).
const CLEARED = {
  OMEGA_ENVIRONMENT: undefined,
  ENVIRONMENT: undefined,
  FUNCTIONS_EMULATOR: undefined,
  TERM_PROGRAM: undefined,
};

describe('Development-only route folder gate', () => {
  test('the folder is not empty — the disk read this suite depends on works', async () => {
    const routes = listDevOnlyRoutes();

    assert.ok(routes.length > 1, `Expected several ${DEV_ONLY_ROUTE_FOLDER}/ routes, got ${routes.length}`);
    assert.ok(routes.includes('test/usage'), 'the usage route is one of them');
    assert.ok(routes.includes('test/redirect'), 'and the redirect route');
  });

  test('every route in the dev-only folder is refused in production', async () => {
    const { omega } = await emulator();
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'production' }, () => {
      const environment = omega.getEnvironment();
      assert.strictEqual(environment, 'production', 'the real omega resolves production');

      for (const route of listDevOnlyRoutes()) {
        assert.strictEqual(isDevOnlyRouteBlocked(route, environment), true, `${route} should be refused in production`);
      }
    });
  });

  test('a route added to the folder later is refused without touching the guard', async () => {
    const { omega } = await emulator();
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'production' }, () => {
      // Not a file that exists: the point is that the gate keys off the
      // FOLDER, so a handler nobody has written yet is already covered.
      assert.strictEqual(isDevOnlyRouteBlocked(`${DEV_ONLY_ROUTE_FOLDER}/some-future-debug-route`, omega.getEnvironment()), true, 'a not-yet-written test route is gated by default');
    });
  });

  test('the same routes serve under the emulator (development AND testing)', async () => {
    const { omega } = await emulator();
    const scenarios = [
      { env: { OMEGA_ENVIRONMENT: 'development' }, wanted: 'development' },
      { env: { OMEGA_ENVIRONMENT: 'testing' }, wanted: 'testing' },
    ];

    for (const scenario of scenarios) {
      withEnv({ ...CLEARED, ...scenario.env }, () => {
        const environment = omega.getEnvironment();
        assert.strictEqual(environment, scenario.wanted, `the real omega resolves ${scenario.wanted}`);

        for (const route of listDevOnlyRoutes()) {
          assert.strictEqual(isDevOnlyRouteBlocked(route, environment), false, `${route} must still serve in ${scenario.wanted}`);
        }
      });
    }
  });

  test('test/health is no carve-out either — the folder gate has none', async () => {
    const { omega } = await emulator();
    // @omega.js/manager's live API check on a PRODUCTION host reads the REAL
    // `routes/health` route (covered by test/routes/health.test.js), so the
    // folder gate carries no exception list and no mechanism for one.
    assert.strictEqual(pipeline.DEV_ONLY_ROUTE_EXCEPTIONS, undefined, 'the exception mechanism is gone, not just emptied');

    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'production' }, () => {
      assert.strictEqual(isDevOnlyRouteBlocked('test/health', omega.getEnvironment()), true, 'the old probe path is refused in production like every other test route');
    });
  });

  test('routes outside the folder are never gated', async () => {
    const { omega } = await emulator();
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'production' }, () => {
      const environment = omega.getEnvironment();

      for (const route of ['', 'user/sign-up', 'payments/intent', 'general/uuid', 'testing/thing', 'contest']) {
        assert.strictEqual(isDevOnlyRouteBlocked(route, environment), false, `${route || '<root>'} is a real route and must answer in production`);
      }
    });
  });

  test('the URL shapes the function path hands in are normalized before the check', async () => {
    const { omega } = await emulator();
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'production' }, () => {
      const environment = omega.getEnvironment();

      // The router takes routePath straight off the request URL, so a
      // trailing slash, a .js suffix or a case variant must not walk past
      // the gate.
      for (const route of ['test/usage', 'test/usage/', '/test/usage', 'test/usage.js', 'TEST/usage', 'Test/Usage']) {
        assert.strictEqual(isDevOnlyRouteBlocked(route, environment), true, `${route} is refused in production`);
      }

      // Dot segments: the loader's path.resolve() collapses these to
      // routes/test/usage, so the gate has to read them the same way or a
      // caller reaches the handler with a `./` in front of it.
      for (const route of ['./test/usage', './/test/usage', 'x/../test/usage', './/./test/usage']) {
        assert.strictEqual(isDevOnlyRouteBlocked(route, environment), true, `${route} resolves into the folder and is refused`);
      }
    });
  });

  test('a route path may not escape the routes directory', async () => {
    // path.resolve() rewrites the path the loader require()s, so these are
    // refused on their SHAPE; environment plays no part.
    const escaping = [
      // Climbs out: `/omega/../schemas/test/usage` require()s a schema
      // module as a handler.
      '../schemas/test/usage',
      '../../etc/passwd',
      // Climbs out and back IN: resolves to routes/test/usage, so the
      // folder gate alone never sees a `test` first segment.
      '../routes/test/usage',
      // Absolute: path.resolve() would hand it the whole filesystem.
      '/schemas/test/usage',
      '//schemas/test/usage',
    ];

    for (const route of escaping) {
      assert.strictEqual(isRouteOutsideRoutesDir(route), true, `${route} must be refused before the loader sees it`);
    }
  });

  test('ordinary route paths are not mistaken for an escape', async () => {
    for (const route of ['', 'test/usage', './test/usage', 'x/../test/usage', 'user/sign-up', 'general/uuid', 'items/export']) {
      assert.strictEqual(isRouteOutsideRoutesDir(route), false, `${route || '<root>'} stays inside the routes directory`);
    }
  });
});
