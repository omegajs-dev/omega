/**
 * Test: router.js and framework-dirs.js: request URL to pipeline route path
 *
 * Every incoming HTTP request enters the pipeline through this one resolution:
 * /omega/… is the canonical prefix and /omega_api/… the direct Cloud Function
 * URL, each only as a whole segment. Everything else keeps its path, minus the
 * leading slash, a legacy client's /backend-manager/ included.
 *
 * dispatch() serves the MCP endpoint, else the FRAMEWORK's route of that name:
 * a consumer route rides its own function (omega.routes.run()).
 */
const { dispatch } = require('../../dist/omega/router.js');
const { resolveRoutePath } = require('../../dist/omega/framework-dirs.js');
const { bootOmega } = require('../lib/_boot-omega.js');
const { serveOnce } = require('../lib/_handler-cases.js');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/backend/test');

// The router only ever reads req.path.
const resolve = (path) => resolveRoutePath({ path });

// A consumer cwd whose routes/ carries a route the framework does not ship
const consumerCwd = (route) => writeTree({
  [`routes/${route}/get.js`]: "export default async ({ ctx }) => ctx.respond({ from: 'consumer' });",
}, 'omega-backend-router-');

describe('router resolveRoutePath() route path extraction', () => {
  // ─── The canonical prefix ───
  test('strips-the-omega-prefix', async () => {
    assert.strictEqual(resolve('/omega/user/sign-up'), 'user/sign-up');
    assert.strictEqual(resolve('/omega/admin/posts'), 'admin/posts');
  });

  // The direct Cloud Function URL. The prefix alternation is ordered
  // longest-first AND followed by a boundary assertion, so `omega` can
  // never win a `/omega_api/…` path and leave `_api/…`, a route that
  // cannot exist.
  test('strips-the-direct-function-url-prefix', async () => {
    assert.strictEqual(resolve('/omega_api/user/sign-up'), 'user/sign-up');
  });

  // A brand on a default Pages host calls `<functions address>/omega_api/omega/health`;
  // Cloud Functions hands the function the path after its name, so the router
  // sees `/omega/health` and must still find the route.
  test('the-functions-address-path-of-a-pages-brand-resolves-its-route', async () => {
    assert.strictEqual(resolve('/omega/health'), 'health');
  });

  test('a-legacy-clients-backend-manager-path-carries-no-prefix', async () => {
    assert.strictEqual(resolve('/backend-manager/user/sign-up'), 'backend-manager/user/sign-up');
  });

  // ─── Bare prefixes and depth ───
  test('a-bare-prefix-resolves-to-the-empty-route', async () => {
    assert.strictEqual(resolve('/omega/'), '');
    assert.strictEqual(resolve('/omega'), '');
    assert.strictEqual(resolve('/omega_api'), '');
  });

  test('deep-paths-keep-every-remaining-segment', async () => {
    assert.strictEqual(resolve('/omega/payment/subscription/cancel'), 'payment/subscription/cancel');
    assert.strictEqual(resolve('/omega/a/b/c/d/e'), 'a/b/c/d/e');
  });

  test('trailing-slashes-are-preserved', async () => {
    assert.strictEqual(resolve('/omega/user/sign-up/'), 'user/sign-up/');
  });

  // ─── Unprefixed and absent paths ───
  test('an-unprefixed-path-just-loses-its-leading-slash', async () => {
    assert.strictEqual(resolve('/user/sign-up'), 'user/sign-up');
    assert.strictEqual(resolve('user/sign-up'), 'user/sign-up');
  });

  test('an-absent-path-resolves-to-the-empty-route', async () => {
    assert.strictEqual(resolve(''), '');
    assert.strictEqual(resolve(undefined), '');
    assert.strictEqual(resolve('/'), '');
  });

  // ─── The prefix must LEAD ───
  test('a-prefix-word-mid-path-is-not-stripped', async () => {
    assert.strictEqual(resolve('/api/omega/user'), 'api/omega/user');
    assert.strictEqual(resolve('/omega/omega/user'), 'omega/user', 'only the leading prefix goes');
  });

  // The prefix must be a WHOLE first segment: a path whose first segment
  // merely starts with a prefix word is not a prefixed path at all, and
  // keeps every character (minus its leading slash).
  test('a-route-merely-starting-with-a-prefix-word-is-untouched', async () => {
    assert.strictEqual(resolve('/omegatron/user'), 'omegatron/user');
    assert.strictEqual(resolve('/backend-manager-legacy/user'), 'backend-manager-legacy/user');
  });

  // ─── Query strings never reach here (req.path excludes them) ───
  test('the-resolution-returns-the-route-path-string', async () => {
    assert.strictEqual(typeof resolveRoutePath({ path: '/omega/user/sign-up' }), 'string');
  });

  // ─── dispatch(): omega_api serves the framework's routes only ───
  test('a-route-only-the-consumer-ships-answers-the-framework-missing-route', async () => {
    const omega = bootOmega();
    omega.cwd = consumerCwd('only-in-consumer');

    const answer = await serveOnce((req, res) => dispatch(omega, req, res), '/omega/only-in-consumer');

    assert.strictEqual(answer.status, 404, 'the pipeline\'s missing-route answer');
    assert.match(answer.text, /only-in-consumer\): route does not exist/, 'looked up under the framework\'s routes/');
    assert.strictEqual(answer.text.includes('"from":"consumer"'), false, 'the consumer module never answered');
  });

  // `admin/cron/run` is a route, and `admin/cron` above it a folder with no method's file
  test('a-folder-above-a-route-is-no-route-whatever-the-method', async () => {
    const omega = bootOmega();

    for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
      const answer = await serveOnce((req, res) => dispatch(omega, req, res), { path: '/omega/admin/cron', method });

      assert.strictEqual(answer.status, 404, `${method}: ${answer.text}`);
      assert.match(answer.text, /admin\/cron\): route does not exist/, method);
    }
  });
});
