/**
 * The one env reader and the boot guard it powers.
 *
 * `omega.initialize()` validates every required key of the env schema and
 * refuses, in EVERY environment, development included, with ONE error that
 * names them all. The single exempt lane is a process with no consumer
 * omega.json5: the framework booting itself, where there is no brand for a
 * manage run to have minted keys into. (The self-test fixture IS brand-shaped
 * and gets its keys seeded: see ensureFixtureEnv in cli/commands/test-self.js.)
 * The real reader and the real omega module, booted against real temp
 * project dirs. Plain-node unit test (no emulator, no network).
 */

const { baseMissingKeys } = require('../../dist/vendor/config/index.js');
const { getEnvironment } = require('../../dist/vendor/config/environment.js');

const env = require('../../dist/omega/libraries/env.js');
require('../../dist/vendor/devkit/test/temp-home.js');
const assert = require('node:assert/strict');
const { describe, test, withEnv, writeTree, captureConsole } = require('@omega.js/backend/test');

const OMEGA_PATH = require.resolve('../../dist/omega/index.js');
const REQUIRED = baseMissingKeys({}, { target: 'backend', verb: 'start' }).map((row) => row.key);
const NO_REQUIRED = Object.fromEntries(REQUIRED.map((name) => [name, undefined]));
const ALL_REQUIRED = Object.fromEntries(REQUIRED.map((name) => [name, 'fixture-value']));
const MANIFEST = JSON.stringify({ name: 'fixture-backend', version: '0.0.0' });

/** A FRESH omega module, so the boot latches start unset. */
function freshOmegaModule() {
  delete require.cache[OMEGA_PATH];

  return require(OMEGA_PATH);
}

/** A temp project dir, with a brand's config/omega.json5 when asked for one. */
function projectDir({ consumerConfig }) {
  // The boot reads the project manifest for its name/version
  return writeTree({
    'package.json': MANIFEST,
    ...(consumerConfig ? {
      'config/omega.json5': JSON.stringify({
        brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
        targets: { backend: { type: 'backend' } },
      }),
    } : {}),
  }, 'omega-env-guard-');
}

// The ONE input getEnvironment() reads, spelled as the env var it is: a case
// that wants an environment NAMES it, and no ambient signal overrides it.
const PRODUCTION = { OMEGA_ENVIRONMENT: 'production' };
const DEVELOPMENT = { OMEGA_ENVIRONMENT: 'development' };

/**
 * Boot a real omega in `development` with every required key absent, its
 * warnings captured for the rest of the case `t`.
 */
function bootWithoutRequiredKeys(t, { consumerConfig }) {
  const warnings = captureConsole(t, ['warn']);
  const dir = projectDir({ consumerConfig });

  // Naming development here is what makes this boot a development boot
  return withEnv({ ...NO_REQUIRED, ...DEVELOPMENT }, () => {
    const { Omega } = freshOmegaModule();
    const omega = new Omega().initialize({ cwd: dir, runnerHost: true });

    // Read INSIDE the boot's env: this boot's answer is the one it named
    return { omega, warnings, environment: omega.getEnvironment() };
  });
}

/**
 * Boot a real omega with every REQUIRED key seeded (so the required-key guard
 * is satisfied and the CONDITIONAL one is what fires), the given consumer
 * config on disk, and the given environment, its warnings captured for the
 * rest of the case `t`.
 */
function bootWithConfig(t, { config, environment }) {
  const warnings = captureConsole(t, ['warn']);
  const dir = writeTree({ 'package.json': MANIFEST, 'config/omega.json5': JSON.stringify(config) }, 'omega-env-rules-');

  return withEnv({ ...ALL_REQUIRED, RECAPTCHA_SECRET_KEY: undefined, OMEGA_ENVIRONMENT: environment }, () => {
    const { Omega } = freshOmegaModule();
    new Omega().initialize({ cwd: dir, runnerHost: true });
    return { warnings };
  });
}

// A brand whose config makes RECAPTCHA_SECRET_KEY mandatory: the client mints
// tokens the moment a site key exists, and the backend can never verify one
// without the secret half, a 403 on every protected POST.
const HALF_KEYED_CAPTCHA = {
  brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
  captcha: { providers: { recaptcha: { siteKey: '6Lfixture' } } },
  targets: { backend: { type: 'backend' } },
};

describe('The one env reader (#581): declared keys only, and a boot that refuses without the required ones', () => {
  test('reading an undeclared key fails at the read, not at the symptom', () => {
    assert.throws(() => env.get('NOT_IN_THE_ENV_SCHEMA'), (error) => {
      assert.strictEqual(error.name, 'UnknownEnvKeyError');
      assert.match(error.message, /NOT_IN_THE_ENV_SCHEMA/);
      return true;
    });

    // A declared key resolves through the cascade, empty reading as absent
    withEnv({ GH_TOKEN: 'fixture-token' }, () => {
      assert.strictEqual(env.get('GH_TOKEN'), 'fixture-token');
      assert.strictEqual(env.has('GH_TOKEN'), true);
    });

    withEnv({ GH_TOKEN: '' }, () => {
      assert.strictEqual(env.has('GH_TOKEN'), false);
    });
  });

  test('assertRequired() names EVERY missing key in one error, never a value', () => {
    // One key present proves the error lists only what is actually missing
    withEnv({ ...NO_REQUIRED, [REQUIRED[0]]: 'fixture-value-present' }, () => {
      assert.throws(() => env.assertRequired('backend'), (error) => {
        assert.strictEqual(error.name, 'MissingEnvKeysError');
        assert.deepStrictEqual(error.keys, REQUIRED.slice(1));
        for (const name of REQUIRED.slice(1)) {
          assert.ok(error.message.includes(name), `the error names ${name}`);
        }
        assert.ok(!error.message.includes(REQUIRED[0]), 'the key that IS set is not reported missing');
        assert.ok(!error.message.includes('fixture-value-present'), 'no value ever appears in the message');
        return true;
      });
    });
  });

  test("a brand's backend refuses to boot in development, naming the missing keys", (t) => {
    assert.throws(() => bootWithoutRequiredKeys(t, { consumerConfig: true }), (error) => {
      assert.strictEqual(error.name, 'MissingEnvKeysError');
      for (const name of REQUIRED) {
        assert.ok(error.message.includes(name), `the boot failure names ${name}`);
      }
      // The fix, not just the fault
      assert.match(error.message, /omega manage/);
      return true;
    });
  });

  test('one key, every environment: the _DEV twin mechanism is gone (#586)', () => {
    // `.env.<environment>` files overlay the base `.env`, so the cascade has
    // already resolved the one name by the time anything reaches the reader,
    // and a read returns the same value in every environment.
    for (const vars of [DEVELOPMENT, PRODUCTION, { OMEGA_ENVIRONMENT: 'testing' }]) {
      withEnv({ ...vars, STRIPE_SECRET_KEY: 'sk_from_the_cascade' }, () => {
        assert.strictEqual(env.get('STRIPE_SECRET_KEY'), 'sk_from_the_cascade');
      });
    }

    // The twin names are not declared anywhere, so reading one is the
    // undeclared-key programmer error, not a silent undefined
    for (const name of ['STRIPE_SECRET_KEY_DEV', 'PAYPAL_CLIENT_SECRET_DEV', 'CHARGEBEE_API_KEY_DEV']) {
      assert.throws(() => env.get(name), (error) => {
        assert.strictEqual(error.name, 'UnknownEnvKeyError');
        return true;
      }, `${name} must not be a declared key`);
    }

    // A live-shaped value is TRUSTED: the overlay is where a local run puts
    // its test credential, and no key gets a shape guard
    withEnv({ ...DEVELOPMENT, STRIPE_SECRET_KEY: 'sk_live_trusted' }, () => {
      assert.strictEqual(env.get('STRIPE_SECRET_KEY'), 'sk_live_trusted');
    });
  });

  test('env.getEnvironment() IS the one vocabulary the overlay files are named with (#586)', () => {
    // The reader re-exports the ONE environment module's function, under the
    // same name every other OMEGA surface calls it by, with no bare alias.
    assert.strictEqual(env.getEnvironment, getEnvironment, "the reader re-exports @omega.js/config's module, never a second copy");
    assert.strictEqual(env.environment, undefined, 'the bare alias is gone');

    withEnv(DEVELOPMENT, () => assert.strictEqual(env.getEnvironment(), 'development'));
    withEnv(PRODUCTION, () => assert.strictEqual(env.getEnvironment(), 'production'));
    withEnv({ OMEGA_ENVIRONMENT: 'testing' }, () => assert.strictEqual(env.getEnvironment(), 'testing'));
  });

  test('the framework booting itself (no consumer config) warns and boots', (t) => {
    const { warnings, environment } = bootWithoutRequiredKeys(t, { consumerConfig: false });

    assert.strictEqual(environment, 'development', 'the development branch was not reached');

    const guardWarnings = warnings.filter((line) => line.includes('required env'));
    assert.strictEqual(guardWarnings.length, 1, `the fault is still said out loud, got ${guardWarnings.length}`);
    assert.match(guardWarnings[0], /\[@omega\.js\/backend:index\]/);
  });

  test("assertRules() names the key its own config made mandatory, and the path that did (#626)", () => {
    withEnv({ RECAPTCHA_SECRET_KEY: undefined }, () => {
      assert.throws(() => env.assertRules(HALF_KEYED_CAPTCHA), (error) => {
        assert.strictEqual(error.name, 'MissingConditionalEnvKeysError');
        assert.deepStrictEqual(error.keys, ['RECAPTCHA_SECRET_KEY']);
        // The BRAND-level key name, which is what a human sets, and the
        // config path that made it mandatory
        assert.ok(error.message.includes('RECAPTCHA_SECRET_KEY'), 'the error names the key');
        assert.ok(error.message.includes('captcha.providers.recaptcha.siteKey'), 'and the path that requires it');
        return true;
      });
    });

    // The same config with the key present owes nothing
    withEnv({ RECAPTCHA_SECRET_KEY: 'fixture-secret' }, () => {
      assert.strictEqual(env.assertRules(HALF_KEYED_CAPTCHA), undefined);
    });

    // A brand that never set the site key owes nothing either: the rule is
    // one-directional, and an unkeyed brand is sanctioned
    withEnv({ RECAPTCHA_SECRET_KEY: undefined }, () => {
      assert.strictEqual(env.assertRules({ brand: { id: 'fixture' } }), undefined);
    });
  });

  test('a production boot REFUSES on a conditional key, development warns and continues (#626)', (t) => {
    assert.throws(() => bootWithConfig(t, { config: HALF_KEYED_CAPTCHA, environment: 'production' }), (error) => {
      assert.strictEqual(error.name, 'MissingConditionalEnvKeysError');
      assert.ok(error.message.includes('RECAPTCHA_SECRET_KEY'), 'the boot failure names the key');
      return true;
    });

    const { warnings } = bootWithConfig(t, { config: HALF_KEYED_CAPTCHA, environment: 'development' });
    const ruleWarnings = warnings.filter((line) => line.includes('RECAPTCHA_SECRET_KEY'));
    assert.strictEqual(ruleWarnings.length, 1, `one warning line, got ${ruleWarnings.length}`);
    assert.match(ruleWarnings[0], /\[@omega\.js\/backend:index\]/);
    assert.ok(ruleWarnings[0].includes('captcha.providers.recaptcha.siteKey'), 'the warning names the path too');
  });
});
