/**
 * Test: the development-only route folder gate
 *
 * `routes/test/*` exists to exercise the framework, and none of it belongs at a
 * production URL. ONE guard in the request pipeline covers the whole folder, so a NEW
 * test route is gated the day it lands.
 *
 * The decision is pure (route name + environment), so it runs here directly, with the
 * REAL omega resolving the environment. That the folder still serves under the emulator
 * is proven by the `test/routes/test/*` suites.
 */
const fs = require('fs');
const path = require('path');
const pipeline = require('../../dist/omega/pipeline.js');
const assert = require('node:assert/strict');
const { describe, test, emulator } = require('@omega.js/backend/test');
const { signalEnv } = require('../lib/_signal-env.js');
const { omegaOn } = require('../lib/_staged-omega.js');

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

/**
 * What a real omega of the case's own answers for its environment when its env
 * names `environment`, every ambient signal off.
 * @param {string} environment - The name its env carries.
 * @returns {Promise<string>} What getEnvironment() resolves.
 */
async function resolvedEnvironment(environment) {
  const { omega } = await emulator();

  return omegaOn(omega, signalEnv({ OMEGA_ENVIRONMENT: environment })).getEnvironment();
}

describe('Development-only route folder gate', () => {
  test('the folder is not empty — the disk read this suite depends on works', async () => {
    const routes = listDevOnlyRoutes();

    assert.ok(routes.length > 1, `Expected several ${DEV_ONLY_ROUTE_FOLDER}/ routes, got ${routes.length}`);
    assert.ok(routes.includes('test/usage'), 'the usage route is one of them');
    assert.ok(routes.includes('test/redirect'), 'and the redirect route');
  });

  test('every route in the dev-only folder is refused in production', async () => {
    const environment = await resolvedEnvironment('production');
    assert.strictEqual(environment, 'production', 'the real omega resolves production');

    for (const route of listDevOnlyRoutes()) {
      assert.strictEqual(isDevOnlyRouteBlocked(route, environment), true, `${route} should be refused in production`);
    }
  });

  test('a route added to the folder later is refused without touching the guard', async () => {
    // Not a file that exists: the point is that the gate keys off the
    // FOLDER, so a handler nobody has written yet is already covered.
    assert.strictEqual(isDevOnlyRouteBlocked(`${DEV_ONLY_ROUTE_FOLDER}/some-future-debug-route`, await resolvedEnvironment('production')), true, 'a not-yet-written test route is gated by default');
  });

  test('the same routes serve under the emulator (development AND testing)', async () => {
    for (const wanted of ['development', 'testing']) {
      const environment = await resolvedEnvironment(wanted);
      assert.strictEqual(environment, wanted, `the real omega resolves ${wanted}`);

      for (const route of listDevOnlyRoutes()) {
        assert.strictEqual(isDevOnlyRouteBlocked(route, environment), false, `${route} must still serve in ${wanted}`);
      }
    }
  });

  test('test/health is no carve-out either — the folder gate has none', async () => {
    // @omega.js/manager's live API check on a PRODUCTION host reads the REAL
    // `routes/health` route (covered by test/routes/health.test.js), so the
    // folder gate carries no exception list and no mechanism for one.
    assert.strictEqual(pipeline.DEV_ONLY_ROUTE_EXCEPTIONS, undefined, 'the exception mechanism is gone, not just emptied');

    assert.strictEqual(isDevOnlyRouteBlocked('test/health', await resolvedEnvironment('production')), true, 'the old probe path is refused in production like every other test route');
  });

  test('routes outside the folder are never gated', async () => {
    const environment = await resolvedEnvironment('production');

    for (const route of ['', 'user/sign-up', 'payments/intent', 'general/uuid', 'testing/thing', 'contest']) {
      assert.strictEqual(isDevOnlyRouteBlocked(route, environment), false, `${route || '<root>'} is a real route and must answer in production`);
    }
  });

  test('the URL shapes the function path hands in are normalized before the check', async () => {
    const environment = await resolvedEnvironment('production');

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
