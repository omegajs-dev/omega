/**
 * Test: GET /health: the deployed backend's liveness probe
 *
 * A liveness probe is not a test route: it is a REAL route at `/omega/health`,
 * so the development-only folder has zero exceptions. The wiring half
 * round-trips over real HTTP against the emulator. The "answers in production"
 * half is the folder gate's pure decision, the same technique
 * test/pipeline/dev-only-routes.test.js uses, since no emulator runs in production.
 */
const pipeline = require('../../dist/omega/pipeline.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess } = require('@omega.js/backend/test');
const { ownBackend } = require('../lib/_request-lines.js');

const { isDevOnlyRouteBlocked } = pipeline;

// Everything the probe reports, and nothing else: the payload is a fixed set,
// which is also what makes it echo-proof
const PAYLOAD_KEYS = [
  'status',
  'timestamp',
  'environment',
  'projectId',
  'version',
  'backendVersion',
  'testExtendedMode',
];

describe('Health route (public liveness probe)', () => {
  test('serves-unauthenticated-with-the-full-payload', async () => {
    const { http } = await emulator();
    const response = await http.get('omega/health');

    assertSuccess(response, 'The liveness probe should answer without auth');
    assert.strictEqual(response.data.status, 'healthy', 'It should report healthy');

    for (const key of PAYLOAD_KEYS) {
      assert.notStrictEqual(response.data[key], undefined, `The payload should carry ${key}`);
    }

    assert.deepStrictEqual(Object.keys(response.data).sort(), [...PAYLOAD_KEYS].sort(), 'The payload should be exactly the documented fields');

    // @omega.js/manager's live API check compares the deployed version to
    // the npm latest, and the test runner reads the mode off this payload
    assert.strictEqual(typeof response.data.version, 'string', 'version should be a string');
    assert.strictEqual(typeof response.data.backendVersion, 'string', 'backendVersion should be a string');
    assert.strictEqual(typeof response.data.testExtendedMode, 'boolean', 'testExtendedMode should be a boolean');
    assert.ok(['development', 'testing', 'production'].includes(response.data.environment), 'environment should be a resolved environment');
    assert.match(response.data.timestamp, /^\d{4}-\d{2}-\d{2}T/, 'timestamp should be an ISO string');
  });

  test('echoes-no-request-input', async () => {
    const { http } = await emulator();
    // A public, unauthenticated endpoint that reflected anything a caller
    // sent would be a free open-reflection surface on a production host.
    const response = await http.get('omega/health', {
      status: 'pwned',
      projectId: 'evil-project',
      environment: 'production',
      injected: '<script>alert(1)</script>',
    });

    assertSuccess(response, 'Unknown params should not break the probe');
    assert.strictEqual(response.data.status, 'healthy', 'status is the route\'s own, not the caller\'s');
    assert.notStrictEqual(response.data.projectId, 'evil-project', 'projectId is read from config, never echoed');
    assert.notStrictEqual(response.data.environment, 'production', 'environment is resolved, never echoed');
    assert.deepStrictEqual(Object.keys(response.data).sort(), [...PAYLOAD_KEYS].sort(), 'No caller-supplied key should appear in the payload');
  });

  test('an-admin-reads-whether-the-edge-key-fits-and-nobody-else-does', async (t) => {
    const EDGE_KEY = 'made-up-edge-key';
    const ADMIN = { 'omega-admin-key': 'made-up-admin-key' };
    /** What one probe of a backend that holds `held` answers a request with these headers. */
    const probe = async (held, headers) => {
      const { ask } = await ownBackend(t, { env: { OMEGA_ADMIN_KEY: ADMIN['omega-admin-key'], OMEGA_EDGE_KEY: held } });
      const { status, text } = await ask({ path: '/omega/health', headers });

      assert.strictEqual(status, 200, text);
      return JSON.parse(text);
    };

    for (const [held, brought, edgeKey] of [
      ['', undefined, 'none'],
      ['', EDGE_KEY, 'none'],
      [EDGE_KEY, undefined, 'missing'],
      [EDGE_KEY, 'another-key', 'missing'],
      [EDGE_KEY, EDGE_KEY, 'valid'],
    ]) {
      const { edgeKey: said, ...others } = await probe(held, { ...ADMIN, ...(brought && { 'omega-edge-key': brought }) });

      assert.strictEqual(said, edgeKey, `the backend holds "${held}", the request brought "${brought}"`);
      assert.deepStrictEqual(Object.keys(others).sort(), [...PAYLOAD_KEYS].sort());
    }

    const visitor = await probe(EDGE_KEY, { 'omega-edge-key': EDGE_KEY });
    assert.deepStrictEqual(Object.keys(visitor).sort(), [...PAYLOAD_KEYS].sort(), 'a visitor gets the documented fields alone');
  });

  test('answers-in-production-and-under-the-emulator', async () => {
    // The folder gate is a pure decision over (route, environment), so the
    // production leg is provable here: the emulator only ever runs
    // development/testing.
    for (const environment of ['production', 'development', 'testing']) {
      assert.strictEqual(isDevOnlyRouteBlocked('health', environment), false, `The liveness probe must answer in ${environment}`);
    }
  });
});
