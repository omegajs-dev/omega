/**
 * What a running backend reads where its brand wrote nothing: the config schema's own answer,
 * the one `omega deploy` loads, and never a sample of omega's. So a brand that names no Sentry,
 * no plan and no contact address has none, its two mailing lists are collected, and what omega
 * sends by itself or deletes stays off until the brand or its company turns it on.
 *
 * Each case boots a real instance on a brand of its own, written as a deploy uploads it, over a
 * project of its own on the emulator. The stand-ins are clouds: Sentry's SDK and the two lists.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, writeTree, stubModule } = require('@omega.js/backend/test');
const { loadConfig, schemaDefaults, recordBrand, baseMissingKeys } = require('../lib/_shared-config.js');
const { emailRoleOn, marketingOn } = require('../../dist/vendor/config/env-when.js');
const { Omega } = require('../../dist/omega/index.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { providerModule } = require('../../dist/omega/libraries/email/providers/index.js');
const createIntent = loadHandler(require.resolve('../../dist/omega/routes/payments/intent/post.js'));
const subscribe = loadHandler(require.resolve('../../dist/omega/routes/marketing/contacts/post.js'));
const preferences = loadHandler(require.resolve('../../dist/omega/routes/marketing/email-preferences/post.js'));
const onDelete = loadHandler(require.resolve('../../dist/omega/events/auth/on-delete.js'));
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownContext } = require('../lib/_own-omega.js');
const { buildUser, callHandler, recordingResponse } = require('../lib/_route-harness.js');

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

describe('What a running backend sends by itself, and its clean-up of contacts', () => {
  // The three jobs' sections, written alike
  const all = (section) => ({ marketing: { campaigns: { recurring: section }, newsletter: { recurring: section }, prune: section } });

  for (const [what, brand, company, on] of [
    ['nobody writes a line', {}, undefined, false],
    ['the brand writes enabled: true', all({ enabled: true }), undefined, true],
    ['its company alone writes enabled: true', {}, all({ enabled: true }), true],
    ['the brand writes enabled: false over its company\'s true', all({ enabled: false }), all({ enabled: true }), false],
    ['a null stands at the switch', all({ enabled: null }), undefined, false],
    ['a null stands for the whole section', all(null), undefined, false],
  ]) {
    test(`all three are ${on ? 'on' : 'off'} when ${what}, and both lists are collected`, () => {
      const { config } = boot(brand, { company }).omega;
      const jobs = Object.fromEntries(['campaigns.recurring', 'newsletter.recurring', 'prune'].map((key) => [key, marketingOn(key)(config)]));
      const lists = Object.fromEntries(['campaigns', 'newsletter'].map((role) => [role, emailRoleOn(role)(config)]));

      assert.deepStrictEqual({ jobs, lists }, { jobs: { 'campaigns.recurring': on, 'newsletter.recurring': on, prune: on }, lists: { campaigns: true, newsletter: true } });
    });
  }
});

describe('Which mailing lists a running backend asks about a person', () => {
  const UID = '_test-config-defaults-reader';
  const EMAIL = 'mailing.reader@omegajs-test.dev';
  const ACCOUNT = { auth: { uid: UID, email: EMAIL }, consent: { marketing: { status: 'granted' } } };

  /** One request a person makes, through the real route. */
  async function request(omega, route, data, user) {
    const res = recordingResponse();
    const { ctx } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body: data }, res }, { user });

    await route({ ctx, omega, user: ctx.user, data, analytics: ctx.analytics });
    assert.strictEqual(res.sent.code, 200, `the route answers 200; it answered ${JSON.stringify(res.sent)}`);
  }

  // Each way a person's address joins or leaves the lists, and what a list is asked then
  const WAYS = {
    'an address comes through the newsletter form': ['addContact', (omega) => request(omega, subscribe, { email: EMAIL, firstName: 'Mailing', lastName: 'Reader' })],
    'an account that ticked the marketing box is synced': ['addContact', (omega) => ownContext(omega).ctx.email.sync(UID)],
    'a person opts out on the account page': ['removeContact', (omega) => request(omega, preferences, { action: 'unsubscribe' }, ACCOUNT)],
    'an account is deleted': ['removeContact', (omega) => onDelete({ ...ownContext(omega), omega, user: { uid: UID, email: EMAIL }, context: { eventType: 'providers/firebase.auth/eventTypes/user.delete' } })],
  };

  for (const [who, written, lists] of [
    ['a brand that writes nothing asks both SendGrid and Beehiiv once', {}, ['beehiiv', 'sendgrid']],
    ['a brand with marketing.newsletter.enabled: false asks SendGrid alone', { marketing: { newsletter: { enabled: false } } }, ['sendgrid']],
  ]) {
    for (const [when, [call, happens]] of Object.entries(WAYS)) {
      test(`${who} when ${when}`, async (t) => {
        const own = await ownFirestore({ docs: { [`users/${UID}`]: ACCOUNT } });
        // The extended lane is the one where a testing run reaches the lists
        const { omega } = boot(written, { vars: { TEST_EXTENDED_MODE: '1', SENDGRID_API_KEY: 'sg-test-key', BEEHIIV_API_KEY: 'bh-test-key' } });
        const asked = [];

        omega.firebase.admin = own.admin;

        // The two lists are clouds
        for (const list of ['sendgrid', 'beehiiv']) {
          t.mock.method(providerModule(list), 'buildFields', async () => ({}));
          for (const name of ['addContact', 'removeContact']) {
            t.mock.method(providerModule(list), name, async (person) => { asked.push([list, name, person.email || person]); return { success: true }; });
          }
        }

        await happens(omega);

        assert.deepStrictEqual(asked.sort(), lists.map((list) => [list, call, EMAIL]));
      });
    }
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
