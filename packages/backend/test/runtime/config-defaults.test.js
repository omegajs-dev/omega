/**
 * What a running backend reads where its brand wrote nothing: the config schema's own answer,
 * the one `omega deploy` loads, and never a sample of omega's. So a brand that names no Sentry,
 * no plan and no contact address has none, and the two jobs that cost money or delete contacts
 * stay off until the brand or its company turns them on.
 *
 * Each case boots a real instance on a brand of its own, written as a deploy uploads it. The one
 * stand-in is Sentry's SDK, a cloud. The checkout runs over a project of its own on the emulator.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, writeTree, stubModule } = require('@omega.js/backend/test');
const { loadConfig, schemaDefaults, recordBrand, baseMissingKeys } = require('../lib/_shared-config.js');
const { emailRoleOn, marketingOn } = require('../../dist/vendor/config/env-when.js');
const { Omega } = require('../../dist/omega/index.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const createIntent = loadHandler(require.resolve('../../dist/omega/routes/payments/intent/post.js'));
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownContext } = require('../lib/_own-omega.js');
const { buildUser, callHandler } = require('../lib/_route-harness.js');

const BRAND = { id: 'acme', name: 'Acme', url: 'https://acme.test' };
const COMPANY = { id: 'acme-co', name: 'Acme Co', url: 'https://acme-co.test' };
const PRODUCTION = { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined };

/**
 * Boot a backend on a brand of the case's own.
 * @param {object|null} [written] - What the brand's config holds beside its id, name, url and target; null for no file
 * @param {object} [options]
 * @param {object} [options.company] - What its company writes for every brand of it
 * @param {Object<string, string|undefined>} [options.vars] - Vars on the instance's own env, over a testing run's
 * @param {boolean} [options.sentry] - Start Sentry as a deployed backend does, which a booted one here leaves off
 * @returns {{ omega: object, dir: string, env: object }} The instance, the folder it runs in and its env
 */
function boot(written = {}, { company, vars, sentry } = {}) {
  const env = ownEnv({ OMEGA_HOME: mkTmp('omega-defaults-home-'), OMEGA_ENVIRONMENT: 'testing', TEST_EXTENDED_MODE: undefined, ...vars });

  for (const { key } of baseMissingKeys(env, { target: 'backend', verb: 'start' })) env[key] = 'fixture-value';

  if (company) {
    const root = writeTree({
      'config/omega.json5': JSON.stringify({ brand: COMPANY, company: { id: 'self' } }),
      'company/config/omega.json5': JSON.stringify(company),
    }, 'omega-defaults-company-');

    recordBrand({ ...COMPANY, root }, { env });
  }

  const config = { brand: BRAND, ...(company ? { company: { id: COMPANY.id } } : {}), targets: { backend: { type: 'backend' } }, ...written };
  const dir = path.join(writeTree({
    'dist/package.json': JSON.stringify({ name: 'fixture-backend', version: '0.0.0' }),
    ...(written ? { 'dist/config/omega.json5': JSON.stringify(config) } : {}),
  }, 'omega-defaults-brand-'), 'dist');

  return { omega: new Omega().initialize({ cwd: dir, runnerHost: true, env, ...(sentry ? { sentry } : {}) }), dir, env };
}

describe('The newsletter and the clean-up of contacts in a running backend', () => {
  // The two jobs' sections, written alike
  const both = (section) => ({ marketing: { newsletter: section, prune: section } });

  for (const [what, brand, company, on] of [
    ['nobody writes a line', {}, undefined, false],
    ['the brand writes enabled: true', both({ enabled: true }), undefined, true],
    ['its company alone writes enabled: true', {}, both({ enabled: true }), true],
    ['the brand writes enabled: false over its company\'s true', both({ enabled: false }), both({ enabled: true }), false],
    ['a null stands at the switch', both({ enabled: null }), undefined, false],
    ['a null stands for the whole section', both(null), undefined, false],
  ]) {
    test(`both are ${on ? 'on' : 'off'} when ${what}`, () => {
      const { config } = boot(brand, { company }).omega;

      assert.deepStrictEqual({ newsletter: emailRoleOn('newsletter')(config), prune: marketingOn('prune')(config) }, { newsletter: on, prune: on });
    });
  }
});

describe('A running backend\'s config is its brand\'s own', () => {
  for (const [what, written, company] of [
    ['a brand that writes only who it is', {}, undefined],
    ['a brand of a company, with sections of its own', { marketing: { newsletter: { enabled: true } }, reviews: { sites: ['reviews.test'] } }, { payment: { currency: 'EUR' }, blog: { enabled: true } }],
  ]) {
    test(`${what} runs on the config omega deploy loads for it, key for key`, () => {
      const { omega, dir, env } = boot(written, { company, vars: PRODUCTION });
      // The boot adds the derived values, and nothing else
      const { resolved: _resolved, ...running } = omega.config;

      assert.deepStrictEqual(running, loadConfig(dir, 'backend', { env, environment: 'production' }).config);
    });
  }

  test('a folder with no config file at all runs on the schema\'s defaults alone', () => {
    const { resolved: _resolved, ...running } = boot(null).omega.config;

    assert.deepStrictEqual(running, schemaDefaults('backend'));
  });

  test('in production Sentry starts for a brand with an address, and never for one without', (t) => {
    const started = [];
    const dsn = 'https://key@o1.ingest.sentry.io/1';

    t.after(stubModule(require.resolve('@sentry/node'), { init: (options) => { started.push(options.dsn); } }));

    boot({}, { vars: PRODUCTION, sentry: true });
    assert.deepStrictEqual(started, [], 'nobody is reported to');

    boot({ monitoring: { providers: { sentry: { dsn } } } }, { vars: PRODUCTION, sentry: true });
    assert.deepStrictEqual(started, [dsn]);
  });

  test('a brand with its own features and no plans knows those features alone, and refuses a checkout of premium', async () => {
    const uid = '_test-config-defaults-buyer';
    const own = await ownFirestore({ docs: { [`users/${uid}`]: { auth: { uid } } }, authUids: [uid] });
    const { omega } = boot({ features: { exports: { name: 'Exports', usage: {} } } });

    omega.firebase.admin = own.admin;

    const sent = await callHandler({
      omega,
      handler: createIntent,
      functionName: 'payments-intent',
      user: buildUser({ auth: { uid, email: 'buyer@acme.test' } }),
      data: { provider: 'test', productId: 'premium', frequency: 'monthly' },
    });

    assert.deepStrictEqual(Object.keys(omega.config.features), ['exports']);
    assert.strictEqual(sent.code, 400, `the checkout is refused; it answered ${JSON.stringify(sent)}`);
    assert.match(String(sent.body), /'premium' not found/);
  });

  test('a brand with no contact address sends no mail, and the refusal names the key', async () => {
    const { ctx } = ownContext(boot().omega);

    await assert.rejects(ctx.email.send({ to: 'user@acme.test', subject: 'Hi', template: 'card', data: { content: { title: 'Hi', message: 'Hello' } } }), {
      message: 'Missing brand.contact.email in config/omega.json5',
      code: 400,
    });
  });
});
