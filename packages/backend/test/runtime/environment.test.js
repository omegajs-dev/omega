/**
 * Test: environment detection + URL helpers
 *
 * Contract (see docs/backend/environment-detection.md):
 *   - getEnvironment() reads ONE input, `OMEGA_ENVIRONMENT`, which the boot sets once. It
 *     answers 'development' | 'testing' | 'production', and a missing input throws by name.
 *   - isDevelopment()/isProduction()/isTesting() DERIVE from it and never read raw signals.
 *   - getApiUrl/getFunctionsUrl/getWebsiteUrl resolve LOCAL in dev OR testing, prod
 *     otherwise. The parent helpers ALWAYS return the live URL (no localhost).
 *   - The ctx forwards each method to its omega (identical results).
 *   - Each instance answers from the env it was booted on, never from another's.
 */

// The local port a getter must answer with: the RESOLVED one the CLI injected
// into this runner child (OMEGA_<NAME>_PORT), classic default when unset. A
// second stack on 5001/5002 moves the whole map and the getters move with it,
// while a getter that hardcodes its port answers the classic number and fails.

// The classic default is READ, never re-typed: `CLASSIC_PORTS` is the one home
// of those numbers. The env read stays this file's own, so a getter that stops
// honouring the injected map still fails here.
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, changedEnvNames } = require('@omega.js/backend/test');
const { CLASSIC_PORTS } = require('../../dist/vendor/config/index.js');
const Context = require('../../dist/omega/context.js');
const { signalEnv } = require('../lib/_signal-env.js');
const { omegaOn } = require('../lib/_staged-omega.js');

function localPort(name) {
  return process.env[`OMEGA_${name.toUpperCase()}_PORT`] || CLASSIC_PORTS[name];
}

/** A real omega of the case's own, the run's brand booted on `signalEnv(vars)`. */
async function omegaWith(vars) {
  const { omega } = await emulator();

  return omegaOn(omega, signalEnv(vars));
}

describe('Environment detection + URL helpers', () => {
  // ─── getEnvironment() resolution + precedence ───
  test('getEnvironment: the one input is the answer, whatever the ambient signals say', async () => {
    // The boot resolved the input once; nothing re-sniffs ENVIRONMENT or
    // FUNCTIONS_EMULATOR at read time.
    const omega = await omegaWith({ OMEGA_ENVIRONMENT: 'testing', ENVIRONMENT: 'production' });

    assert.strictEqual(omega.getEnvironment(), 'testing');
  });

  test('getEnvironment: production when the lane named production', async () => {
    const omega = await omegaWith({ OMEGA_ENVIRONMENT: 'production' });

    assert.strictEqual(omega.getEnvironment(), 'production');
  });

  test('getEnvironment: development when the lane named development', async () => {
    const omega = await omegaWith({ OMEGA_ENVIRONMENT: 'development' });

    assert.strictEqual(omega.getEnvironment(), 'development');
  });

  test('the boot resolves the input from the ambient answer: FUNCTIONS_EMULATOR is development', async () => {
    const booted = async (vars) => (await omegaWith(vars)).getEnvironment();

    assert.strictEqual(await booted({ FUNCTIONS_EMULATOR: 'true' }), 'development');
    assert.strictEqual(await booted({ ENVIRONMENT: 'production' }), 'production');
    assert.strictEqual(await booted({}), 'production', 'no signal is production, a deployed function carries none');
    // And the input, once named, wins over every ambient signal.
    assert.strictEqual(await booted({ OMEGA_ENVIRONMENT: 'development', ENVIRONMENT: 'production' }), 'development');
  });

  test('getEnvironment: NO default, a missing input is a loud error naming the variable', async () => {
    const { omega } = await emulator();
    const env = signalEnv({ OMEGA_ENVIRONMENT: 'testing' });
    const own = omegaOn(omega, env);

    // There is no default here: an env whose lane never named an environment
    // says so instead of guessing one.
    delete env.OMEGA_ENVIRONMENT;

    assert.throws(() => own.getEnvironment(), { message: /OMEGA_ENVIRONMENT/ }, 'an env that names no environment must refuse, never answer');
  });

  test('two instances booted in one process on different envs each answer their own environment and URLs, and the process keeps its own', async () => {
    const before = { ...process.env };
    const development = await omegaWith({ OMEGA_ENVIRONMENT: 'development', OMEGA_HTTPS_PORT: undefined, OMEGA_HOSTING_PORT: '5022', OMEGA_FUNCTIONS_PORT: '5021', OMEGA_WEBSITE_PORT: '4020' });
    const production = await omegaWith({ OMEGA_ENVIRONMENT: 'production' });

    // Read once both have booted, so a boot that wrote the process would show
    assert.strictEqual(development.getEnvironment(), 'development');
    assert.strictEqual(development.getApiUrl(), 'http://localhost:5022');
    assert.match(development.getFunctionsUrl(), /^http:\/\/localhost:5021\//);
    assert.strictEqual(development.getWebsiteUrl(), 'http://localhost:4020');

    assert.strictEqual(production.getEnvironment(), 'production');
    assert.match(production.getApiUrl(), /^https:\/\/api\./);
    assert.match(production.getFunctionsUrl(), /cloudfunctions\.net$/);
    assert.strictEqual(production.getWebsiteUrl().includes('localhost'), false);

    assert.deepStrictEqual(changedEnvNames(before), [], 'no boot on an env of its own writes the process\'s');
  });

  test('the test lane names testing through the one input, here and in the Functions runtime', async () => {
    const { http, omega } = await emulator();
    // The lane (the gate) sets OMEGA_ENVIRONMENT=testing on every child it
    // starts and no other test-run name, so this process reads it untouched.
    assert.strictEqual(process.env.OMEGA_ENVIRONMENT, 'testing', 'the runner child carries the one input');
    assert.strictEqual(process.env.OMEGA_TEST_MODE, undefined, 'the retired test-mode flag is set by no lane');
    assert.strictEqual(omega.isTesting(), true, 'isTesting() answers the test run');

    const response = await http.as('none').get('omega/health');

    assertSuccess(response, 'the liveness probe answers');
    assert.strictEqual(response.data.environment, 'testing', 'the Functions runtime resolves testing from the same input');
  });

  // ─── The KEY invariant: is*() derive from getEnvironment() and can NEVER disagree ───
  test('invariant: is*() exactly matches getEnvironment() across every scenario', async () => {
    const scenarios = [
      { env: { OMEGA_ENVIRONMENT: 'testing', ENVIRONMENT: 'production' }, wanted: 'testing' },
      { env: { OMEGA_ENVIRONMENT: 'production' },                     wanted: 'production' },
      { env: { OMEGA_ENVIRONMENT: 'development' },                    wanted: 'development' },
    ];
    for (const s of scenarios) {
      const omega = await omegaWith(s.env);
      const e = omega.getEnvironment();
      assert.strictEqual(e, s.wanted, `getEnvironment for ${JSON.stringify(s.env)}`);
      // Each is*() must equal (getEnvironment() === its value): no independent reads.
      assert.strictEqual(omega.isDevelopment(), e === 'development', `isDevelopment for ${e}`);
      assert.strictEqual(omega.isTesting(), e === 'testing', `isTesting for ${e}`);
      assert.strictEqual(omega.isProduction(), e === 'production', `isProduction for ${e}`);
    }
  });

  test('invariant: exactly one of is*() is true in every scenario (mutually exclusive)', async () => {
    for (const environment of ['testing', 'production', 'development']) {
      const omega = await omegaWith({ OMEGA_ENVIRONMENT: environment });
      const trueCount = [omega.isDevelopment(), omega.isTesting(), omega.isProduction()]
        .filter(Boolean).length;
      assert.strictEqual(trueCount, 1, `exactly one true for ${environment}`);
    }
  });

  test('isProduction is a real positive check (NOT just !isDevelopment): false in testing', async () => {
    const omega = await omegaWith({ OMEGA_ENVIRONMENT: 'testing' });

    assert.strictEqual(omega.isDevelopment(), false, 'isDevelopment false in testing');
    assert.strictEqual(omega.isProduction(), false, 'isProduction false in testing');
    assert.strictEqual(omega.isTesting(), true, 'isTesting true in testing');
  });

  // ─── ctx forwards to the Omega instance (identical results) ───
  test('ctx forwards getEnvironment()/is*() to the omega (identical)', async () => {
    for (const environment of ['testing', 'production', 'development']) {
      const omega = await omegaWith({ OMEGA_ENVIRONMENT: environment });
      const ctx = new Context(omega, {}, { functionName: 'environment' });

      assert.strictEqual(ctx.getEnvironment(), environment, 'getEnvironment forward');
      assert.strictEqual(ctx.isDevelopment(), omega.isDevelopment(), 'isDevelopment forward');
      assert.strictEqual(ctx.isTesting(), omega.isTesting(), 'isTesting forward');
      assert.strictEqual(ctx.isProduction(), omega.isProduction(), 'isProduction forward');
    }
  });

  // ─── URL helpers: local in dev/testing, production otherwise ───
  test('getApiUrl: localhost in development AND testing, prod otherwise', async () => {
    const hosting = `http://localhost:${localPort('hosting')}`;
    const apiUrl = async (environment) => (await omegaWith({ OMEGA_ENVIRONMENT: environment })).getApiUrl();

    assert.strictEqual(await apiUrl('development'), hosting, 'dev → localhost');
    assert.strictEqual(await apiUrl('testing'), hosting, 'testing → localhost');
    assert.match(await apiUrl('production'), /^https:\/\/api\./, 'prod → api.<domain>');
  });

  test('getApiUrl: an explicit environment argument overrides the current one', async () => {
    const { omega } = await emulator();
    // Under the test harness we're in 'testing', but an explicit arg forces the mapping.
    assert.strictEqual(omega.getApiUrl('development'), `http://localhost:${localPort('hosting')}`, "arg 'development' → localhost");
    assert.match(omega.getApiUrl('production'), /^https:\/\/api\./, "arg 'production' → prod");
  });

  test('getFunctionsUrl: localhost in development AND testing, cloudfunctions otherwise', async () => {
    const functions = new RegExp(`^http://localhost:${localPort('functions')}/`);
    const functionsUrl = async (environment) => (await omegaWith({ OMEGA_ENVIRONMENT: environment })).getFunctionsUrl();

    assert.match(await functionsUrl('development'), functions, `dev → localhost:${localPort('functions')}`);
    assert.match(await functionsUrl('testing'), functions, `testing → localhost:${localPort('functions')}`);
    assert.match(await functionsUrl('production'), /cloudfunctions\.net$/, 'prod → cloudfunctions.net');
  });

  test('getWebsiteUrl: localhost:4000 in development AND testing, brand.url otherwise', async () => {
    // The scheme follows the local https stack: OMEGA_HTTPS_PORT set (the
    // instance runs behind the mkcert proxy) → the website dev server shares
    // the same mkcert default → https. Unset → both sides plain http.
    const website = localPort('website');
    const websiteUrl = async (environment, httpsPort) => (await omegaWith({ OMEGA_ENVIRONMENT: environment, OMEGA_HTTPS_PORT: httpsPort })).getWebsiteUrl();

    assert.strictEqual(await websiteUrl('development'), `http://localhost:${website}`, `dev → localhost:${website}`);
    assert.strictEqual(await websiteUrl('testing'), `http://localhost:${website}`, `testing → localhost:${website}`);
    assert.strictEqual(await websiteUrl('development', '5002'), `https://localhost:${website}`, 'dev behind the https proxy → https website');
    assert.strictEqual((await websiteUrl('production', '5002')).includes('localhost'), false, 'prod → NOT localhost');
  });

  // ─── Parent helpers ALWAYS resolve live (never localhost), even in dev/testing ───
  test('getParentApiUrl / getParentUrl never redirect to localhost (always live)', async () => {
    const { omega } = await emulator();
    // Even under the test harness ('testing'), the parent is a real remote server.
    const parentUrl = omega.getParentUrl();
    const parentApi = omega.getParentApiUrl();
    assert.strictEqual((parentUrl || '').includes('localhost'), false, 'getParentUrl not localhost');
    assert.strictEqual((parentApi || '').includes('localhost'), false, 'getParentApiUrl not localhost');
    // When set, the parent API URL carries the api. subdomain.
    if (parentApi) assert.match(parentApi, /^https:\/\/api\./, 'parent api uses api. subdomain');
  });
});
