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

const reader = require('../../dist/omega/libraries/env.js');
require('../../dist/vendor/devkit/test/temp-home.js');
const assert = require('node:assert/strict');
const { describe, test, applyEnv, ownEnv, writeTree, captureConsole } = require('@omega.js/backend/test');

// What the plain reader and an instance booted with no `env` answer.
applyEnv({ GH_TOKEN: 'process-token' });

const OMEGA_PATH = require.resolve('../../dist/omega/index.js');
const REQUIRED = baseMissingKeys({}, { target: 'backend', verb: 'start' }).map((row) => row.key);
const ALL_REQUIRED = Object.fromEntries(REQUIRED.map((name) => [name, 'fixture-value']));
const MANIFEST = JSON.stringify({ name: 'fixture-backend', version: '0.0.0' });

// The ONE input getEnvironment() reads, spelled as the env var it is: a case
// that wants an environment NAMES it, and no ambient signal overrides it.
const PRODUCTION = { OMEGA_ENVIRONMENT: 'production' };
const DEVELOPMENT = { OMEGA_ENVIRONMENT: 'development' };

/** A temp project dir holding `config` as its omega.json5, or none (the framework booting itself). */
function projectDir(config) {
  // The boot reads the project manifest for its name/version
  return writeTree({
    'package.json': MANIFEST,
    ...(config ? { 'config/omega.json5': JSON.stringify(config) } : {}),
  }, 'omega-env-guard-');
}

/**
 * Boot a real omega on a FRESH module, so the boot latches start unset, its
 * warnings captured for the rest of the case `t`.
 * @param {object} t - The case
 * @param {object} options
 * @param {object} [options.config] - The consumer config on disk; none for the framework booting itself
 * @param {Object<string, string>} [options.env] - The env it runs on; the process's when left off
 * @returns {{ omega: object, warnings: string[] }}
 */
function boot(t, { config, env }) {
  const warnings = captureConsole(t, ['warn']);

  delete require.cache[OMEGA_PATH];
  const { Omega } = require(OMEGA_PATH);

  return { omega: new Omega().initialize({ cwd: projectDir(config), runnerHost: true, env }), warnings };
}

const BRAND = {
  brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
  targets: { backend: { type: 'backend' } },
};

// A brand whose config makes RECAPTCHA_SECRET_KEY mandatory: the client mints
// tokens the moment a site key exists, and the backend can never verify one
// without the secret half, a 403 on every protected POST.
const HALF_KEYED_CAPTCHA = { ...BRAND, captcha: { providers: { recaptcha: { siteKey: '6Lfixture' } } } };

/** An env with every REQUIRED key present, so the CONDITIONAL guard is the one that can fire. */
const keyedEnv = (vars) => ownEnv({ ...ALL_REQUIRED, RECAPTCHA_SECRET_KEY: undefined, ...vars });

describe('The one env reader: declared keys only, and a boot that refuses without the required ones', () => {
  test('reading an undeclared key fails at the read, not at the symptom', () => {
    assert.throws(() => reader.get('NOT_IN_THE_ENV_SCHEMA'), (error) => {
      assert.strictEqual(error.name, 'UnknownEnvKeyError');
      assert.match(error.message, /NOT_IN_THE_ENV_SCHEMA/);
      return true;
    });

    // A declared key resolves through the cascade, empty reading as absent
    const keyed = reader.envReader({ env: ownEnv({ GH_TOKEN: 'fixture-token' }) });

    assert.strictEqual(keyed.get('GH_TOKEN'), 'fixture-token');
    assert.strictEqual(keyed.has('GH_TOKEN'), true);
    assert.strictEqual(reader.envReader({ env: ownEnv({ GH_TOKEN: '' }) }).has('GH_TOKEN'), false);
  });

  test('an instance booted on an env of its own reads its keys from it, and one booted with none from the process', (t) => {
    const own = boot(t, { env: ownEnv({ ...DEVELOPMENT, GH_TOKEN: 'own-token' }) });
    const plain = boot(t, {});

    assert.strictEqual(own.omega.env.get('GH_TOKEN'), 'own-token');
    assert.strictEqual(plain.omega.env.get('GH_TOKEN'), 'process-token');
    assert.strictEqual(reader.get('GH_TOKEN'), 'process-token', 'the plain reader answers from the process, whatever an instance runs on');
  });

  test('a boot names EVERY missing key in one error, never a value', (t) => {
    // One key present proves the error lists only what is actually missing
    const env = { ...ownEnv(REQUIRED), ...DEVELOPMENT, [REQUIRED[0]]: 'fixture-value-present' };

    assert.throws(() => boot(t, { config: BRAND, env }), (error) => {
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

  test("a brand's backend refuses to boot in development, naming the missing keys", (t) => {
    assert.throws(() => boot(t, { config: BRAND, env: { ...ownEnv(REQUIRED), ...DEVELOPMENT } }), (error) => {
      assert.strictEqual(error.name, 'MissingEnvKeysError');
      for (const name of REQUIRED) {
        assert.ok(error.message.includes(name), `the boot failure names ${name}`);
      }
      // The fix, not just the fault
      assert.match(error.message, /omega manage/);
      return true;
    });
  });

  test('one key, every environment: no key has a _DEV twin', () => {
    // `.env.<environment>` files overlay the base `.env`, so the cascade has
    // already resolved the one name by the time anything reaches the reader,
    // and a read returns the same value in every environment.
    for (const vars of [DEVELOPMENT, PRODUCTION, { OMEGA_ENVIRONMENT: 'testing' }]) {
      const env = ownEnv({ ...vars, STRIPE_SECRET_KEY: 'sk_from_the_cascade' });

      assert.strictEqual(reader.envReader({ env }).get('STRIPE_SECRET_KEY'), 'sk_from_the_cascade');
    }

    // The twin names are not declared anywhere, so reading one is the
    // undeclared-key programmer error, not a silent undefined
    for (const name of ['STRIPE_SECRET_KEY_DEV', 'PAYPAL_CLIENT_SECRET_DEV', 'CHARGEBEE_API_KEY_DEV']) {
      assert.throws(() => reader.get(name), (error) => {
        assert.strictEqual(error.name, 'UnknownEnvKeyError');
        return true;
      }, `${name} must not be a declared key`);
    }

    // A live-shaped value is TRUSTED: the overlay is where a local run puts
    // its test credential, and no key gets a shape guard
    const live = ownEnv({ ...DEVELOPMENT, STRIPE_SECRET_KEY: 'sk_live_trusted' });

    assert.strictEqual(reader.envReader({ env: live }).get('STRIPE_SECRET_KEY'), 'sk_live_trusted');
  });

  test('env.getEnvironment() IS the one vocabulary the overlay files are named with', () => {
    // The reader re-exports the ONE environment module's function, under the
    // same name every other OMEGA surface calls it by, with no bare alias.
    assert.strictEqual(reader.getEnvironment, getEnvironment, "the reader re-exports @omega.js/config's module, never a second copy");
    assert.strictEqual(reader.environment, undefined, 'the bare alias is gone');

    for (const name of ['development', 'production', 'testing']) {
      assert.strictEqual(reader.getEnvironment({ env: ownEnv({ OMEGA_ENVIRONMENT: name }) }), name);
    }
  });

  test('the framework booting itself (no consumer config) warns and boots', (t) => {
    const { omega, warnings } = boot(t, { env: { ...ownEnv(REQUIRED), ...DEVELOPMENT } });

    assert.strictEqual(omega.getEnvironment(), 'development', 'the development branch was not reached');

    const guardWarnings = warnings.filter((line) => line.includes('required env'));
    assert.strictEqual(guardWarnings.length, 1, `the fault is still said out loud, got ${guardWarnings.length}`);
    assert.match(guardWarnings[0], /\[@omega\.js\/backend:index\]/);
  });

  test('a production boot REFUSES on the key its own config made mandatory, naming it and the path that did', (t) => {
    assert.throws(() => boot(t, { config: HALF_KEYED_CAPTCHA, env: keyedEnv(PRODUCTION) }), (error) => {
      assert.strictEqual(error.name, 'MissingConditionalEnvKeysError');
      assert.deepStrictEqual(error.keys, ['RECAPTCHA_SECRET_KEY']);
      // The BRAND-level key name, which is what a human sets, and the
      // config path that made it mandatory
      assert.ok(error.message.includes('RECAPTCHA_SECRET_KEY'), 'the error names the key');
      assert.ok(error.message.includes('captcha.providers.recaptcha.siteKey'), 'and the path that requires it');
      return true;
    });

    // The same config with the key present owes nothing
    assert.doesNotThrow(() => boot(t, { config: HALF_KEYED_CAPTCHA, env: keyedEnv({ ...PRODUCTION, RECAPTCHA_SECRET_KEY: 'fixture-secret' }) }));

    // A brand that never set the site key owes nothing either: the rule is
    // one-directional, and an unkeyed brand is sanctioned
    assert.doesNotThrow(() => boot(t, { config: BRAND, env: keyedEnv(PRODUCTION) }));
  });

  test('development warns on a conditional key and continues', (t) => {
    const { warnings } = boot(t, { config: HALF_KEYED_CAPTCHA, env: keyedEnv(DEVELOPMENT) });
    const ruleWarnings = warnings.filter((line) => line.includes('RECAPTCHA_SECRET_KEY'));

    assert.strictEqual(ruleWarnings.length, 1, `one warning line, got ${ruleWarnings.length}`);
    assert.match(ruleWarnings[0], /\[@omega\.js\/backend:index\]/);
    assert.ok(ruleWarnings[0].includes('captcha.providers.recaptcha.siteKey'), 'the warning names the path too');
  });
});
