/**
 * Test: environment detection + URL helpers
 * Covers the Omega instance's getEnvironment() SSOT, the derived is*() checks, the URL
 * builders (getApiUrl / getFunctionsUrl / getWebsiteUrl + parent variants), and the
 * ctx→omega forwarding.
 *
 * Contract (see docs/backend/environment-detection.md):
 *   - getEnvironment() is @omega.js/config's, the ONE environment module every
 *     OMEGA target answers from ([#817](https://github.com/Omega-JS-Stack/omega/issues/817)).
 *     It reads ONE input, `OMEGA_ENVIRONMENT`, which this backend's boot sets
 *     once from the .env cascade's own ambient answer (an already-named
 *     `OMEGA_ENVIRONMENT`, the test lane's `testing` among them, then an explicit
 *     ENVIRONMENT or FUNCTIONS_EMULATOR, else production for a deployed
 *     function). Returns exactly ONE of
 *     'development' | 'testing' | 'production', and a missing input throws by name.
 *   - isDevelopment()/isProduction()/isTesting() DERIVE from getEnvironment() — they
 *     never read raw signals, so they can NEVER disagree with it. Exactly one is true.
 *   - getApiUrl/getFunctionsUrl/getWebsiteUrl resolve LOCAL in dev OR testing, prod
 *     otherwise. The parent helpers ALWAYS return the live URL (no localhost).
 *   - The ctx forwards each method to its omega (identical results).
 */

// The local port a getter must answer with: the RESOLVED one the CLI injected
// into this runner child (OMEGA_<NAME>_PORT, the #291 map), classic default
// when unset. Pinning the classic numbers here failed every bumped run — a
// second stack on 5001/5002 moves the whole map and the getters move with it
// ([#291](https://github.com/Omega-JS-Stack/omega/issues/291)). A getter that
// hardcodes its port still fails these: on a bumped run it answers the classic
// number while this reads the injected one.

// The classic default is READ, never re-typed: `CLASSIC_PORTS` is the one home
// of those numbers and the getters under test answer from the same map
// ([#834](https://github.com/Omega-JS-Stack/omega/issues/834)). The env read
// stays this file's own, so a getter that stopped honouring the injected map
// still fails here.
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, withEnv } = require('@omega.js/backend/test');
const { CLASSIC_PORTS, envEnvironment } = require('../../dist/vendor/config/index.js');
function localPort(name) {
  return process.env[`OMEGA_${name.toUpperCase()}_PORT`] || CLASSIC_PORTS[name];
}

// `OMEGA_ENVIRONMENT` is the ONLY input getEnvironment() reads, so naming it
// is the whole raw-signal surface; the other three are the AMBIENT signals the
// boot resolves it FROM, cleared per case so nothing ambiguous is left.
const CLEARED = {
  OMEGA_ENVIRONMENT: undefined,
  ENVIRONMENT: undefined,
  FUNCTIONS_EMULATOR: undefined,
  TERM_PROGRAM: undefined,
};

describe('Environment detection + URL helpers', () => {
  // ─── getEnvironment() resolution + precedence ───
  test('getEnvironment: the one input is the answer, whatever the ambient signals say', async () => {
    const { omega } = await emulator();
    // The boot resolved the input once; nothing re-sniffs ENVIRONMENT or
    // FUNCTIONS_EMULATOR at read time.
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'testing', ENVIRONMENT: 'production' }, () => {
      assert.strictEqual(omega.getEnvironment(), 'testing');
    });
  });

  test('getEnvironment: production when the lane named production', async () => {
    const { omega } = await emulator();
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'production' }, () => {
      assert.strictEqual(omega.getEnvironment(), 'production');
    });
  });

  test('getEnvironment: development when the lane named development', async () => {
    const { omega } = await emulator();
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'development' }, () => {
      assert.strictEqual(omega.getEnvironment(), 'development');
    });
  });

  test('the boot resolves the input from the ambient answer: FUNCTIONS_EMULATOR is development', async () => {
    const { omega } = await emulator();
    // envEnvironment() is the PRODUCER of the input, and the boot runs it
    // once. Its ambient rules are unchanged: an emulator run is development.
    withEnv({ ...CLEARED, FUNCTIONS_EMULATOR: 'true' }, () => {
      assert.strictEqual(envEnvironment(), 'development');
    });
    withEnv({ ...CLEARED, ENVIRONMENT: 'production' }, () => {
      assert.strictEqual(envEnvironment(), 'production');
    });
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'testing', ENVIRONMENT: 'production' }, () => {
      assert.strictEqual(envEnvironment(), 'testing', 'a test run is not production, whatever else says');
    });
    withEnv(CLEARED, () => {
      assert.strictEqual(envEnvironment(), 'production', 'no signal is production, a deployed function carries none');
    });
    // And the input, once named, wins over every ambient signal.
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'development', ENVIRONMENT: 'production' }, () => {
      assert.strictEqual(envEnvironment(), 'development');
    });
  });

  test('getEnvironment: NO default, a missing input is a loud error naming the variable', async () => {
    const { omega } = await emulator();
    // There is no default here: a process whose lane
    // never named an environment says so instead of guessing one.
    withEnv(CLEARED, () => {
      let thrown = null;

      try {
        omega.getEnvironment();
      } catch (error) {
        thrown = error;
      }

      assert.ok(thrown, 'a process whose lane named no environment must refuse, never answer');
      assert.match(thrown.message, /OMEGA_ENVIRONMENT/, `the refusal names the variable, got: ${thrown && thrown.message}`);
    });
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
    const { omega } = await emulator();
    const scenarios = [
      { env: { OMEGA_ENVIRONMENT: 'testing', ENVIRONMENT: 'production' }, wanted: 'testing' },
      { env: { OMEGA_ENVIRONMENT: 'production' },                     wanted: 'production' },
      { env: { OMEGA_ENVIRONMENT: 'development' },                    wanted: 'development' },
    ];
    for (const s of scenarios) {
      withEnv({ ...CLEARED, ...s.env }, () => {
        const e = omega.getEnvironment();
        assert.strictEqual(e, s.wanted, `getEnvironment for ${JSON.stringify(s.env)}`);
        // Each is*() must equal (getEnvironment() === its value): no independent reads.
        assert.strictEqual(omega.isDevelopment(), e === 'development', `isDevelopment for ${e}`);
        assert.strictEqual(omega.isTesting(), e === 'testing', `isTesting for ${e}`);
        assert.strictEqual(omega.isProduction(), e === 'production', `isProduction for ${e}`);
      });
    }
  });

  test('invariant: exactly one of is*() is true in every scenario (mutually exclusive)', async () => {
    const { omega } = await emulator();
    const envs = [
      { OMEGA_ENVIRONMENT: 'testing' },
      { OMEGA_ENVIRONMENT: 'production' },
      { OMEGA_ENVIRONMENT: 'development' },
    ];
    for (const env of envs) {
      withEnv({ ...CLEARED, ...env }, () => {
        const trueCount = [omega.isDevelopment(), omega.isTesting(), omega.isProduction()]
          .filter(Boolean).length;
        assert.strictEqual(trueCount, 1, `exactly one true for ${JSON.stringify(env)}`);
      });
    }
  });

  test('isProduction is a real positive check (NOT just !isDevelopment) — false in testing', async () => {
    const { omega } = await emulator();
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'testing' }, () => {
      assert.strictEqual(omega.isDevelopment(), false, 'isDevelopment false in testing');
      assert.strictEqual(omega.isProduction(), false, 'isProduction false in testing');
      assert.strictEqual(omega.isTesting(), true, 'isTesting true in testing');
    });
  });

  // ─── ctx forwards to the Omega instance (identical results) ───
  test('ctx forwards getEnvironment()/is*() to the omega (identical)', async () => {
    const { omega, ctx } = await emulator();
    const cases = [
      { OMEGA_ENVIRONMENT: 'testing' },
      { OMEGA_ENVIRONMENT: 'production' },
      { OMEGA_ENVIRONMENT: 'development' },
    ];
    for (const env of cases) {
      withEnv({ ...CLEARED, ...env }, () => {
        assert.strictEqual(ctx.getEnvironment(), omega.getEnvironment(), 'getEnvironment forward');
        assert.strictEqual(ctx.isDevelopment(), omega.isDevelopment(), 'isDevelopment forward');
        assert.strictEqual(ctx.isTesting(), omega.isTesting(), 'isTesting forward');
        assert.strictEqual(ctx.isProduction(), omega.isProduction(), 'isProduction forward');
      });
    }
  });

  // ─── URL helpers: local in dev/testing, production otherwise ───
  test('getApiUrl: localhost in development AND testing, prod otherwise', async () => {
    const { omega } = await emulator();
    const hosting = `http://localhost:${localPort('hosting')}`;
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'development' }, () => {
      assert.strictEqual(omega.getApiUrl(), hosting, 'dev → localhost');
    });
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'testing' }, () => {
      assert.strictEqual(omega.getApiUrl(), hosting, 'testing → localhost');
    });
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'production' }, () => {
      assert.match(omega.getApiUrl(), /^https:\/\/api\./, 'prod → api.<domain>');
    });
  });

  test('getApiUrl: explicit env arg overrides current environment', async () => {
    const { omega } = await emulator();
    // Under the test harness we're in 'testing', but an explicit arg forces the mapping.
    assert.strictEqual(omega.getApiUrl('development'), `http://localhost:${localPort('hosting')}`, "arg 'development' → localhost");
    assert.match(omega.getApiUrl('production'), /^https:\/\/api\./, "arg 'production' → prod");
  });

  test('getFunctionsUrl: localhost in development AND testing, cloudfunctions otherwise', async () => {
    const { omega } = await emulator();
    const functions = new RegExp(`^http://localhost:${localPort('functions')}/`);
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'development' }, () => {
      assert.match(omega.getFunctionsUrl(), functions, `dev → localhost:${localPort('functions')}`);
    });
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'testing' }, () => {
      assert.match(omega.getFunctionsUrl(), functions, `testing → localhost:${localPort('functions')}`);
    });
    withEnv({ ...CLEARED, OMEGA_ENVIRONMENT: 'production' }, () => {
      assert.match(omega.getFunctionsUrl(), /cloudfunctions\.net$/, 'prod → cloudfunctions.net');
    });
  });

  test('getWebsiteUrl: localhost:4000 in development AND testing, brand.url otherwise', async () => {
    const { omega } = await emulator();
    // The scheme follows the local https stack (cp177): OMEGA_HTTPS_PORT set
    // (this process runs behind the mkcert proxy) → the website dev server
    // shares the same mkcert default → https. Unset → both sides plain http.
    // Controlled explicitly in BOTH directions so ambient env can't skew it.
    const website = localPort('website');
    const plain = { ...CLEARED, OMEGA_HTTPS_PORT: undefined };
    const proxied = { ...CLEARED, OMEGA_HTTPS_PORT: '5002' };

    withEnv({ ...plain, OMEGA_ENVIRONMENT: 'development' }, () => {
      assert.strictEqual(omega.getWebsiteUrl(), `http://localhost:${website}`, `dev → localhost:${website}`);
    });
    withEnv({ ...plain, OMEGA_ENVIRONMENT: 'testing' }, () => {
      assert.strictEqual(omega.getWebsiteUrl(), `http://localhost:${website}`, `testing → localhost:${website}`);
    });
    withEnv({ ...proxied, OMEGA_ENVIRONMENT: 'development' }, () => {
      assert.strictEqual(omega.getWebsiteUrl(), `https://localhost:${website}`, 'dev behind the https proxy → https website');
    });
    withEnv({ ...proxied, OMEGA_ENVIRONMENT: 'production' }, () => {
      const url = omega.getWebsiteUrl();
      assert.strictEqual(url.includes('localhost'), false, 'prod → NOT localhost');
    });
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
