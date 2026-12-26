/**
 * Where an answer is saved. What every brand of a company shares is saved once, in the
 * company's folder; every other answer stays in the brand that gave it. Each case has a
 * machine of its own with one company on it, and each run reads the files afresh, as
 * `omega manage` does.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv, stripVTControlCharacters } = require('node:util');
const JSON5 = require('json5');

const { OPERATIONS, serviceInputSpec } = require('../../../src/config.js');
const { writeBrandConfig } = require('../../../src/lib/config-write.js');
const { writeEnvValue } = require('../../../src/lib/env-secret.js');
const { requestServiceInput } = require('../../../src/lib/service-input.js');
const ensureBilling = require('../../../src/services/cloud/ensure/billing.js');
const { brandRun } = require('../../lib/brand-run.js');
const { fakeFirebase, convergedResponses, runService } = require('../../lib/cloud-fixture.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');
const { CREDENTIAL_NAMES } = require('../../lib/credential-names.js');
const { openTtyPrompt } = require('../../lib/interactive.js');

const ACCOUNT = 'billingAccounts/FIXTURE-1';

// ─── The values and keys, each with an answer to give ────────────────────────

const SHARED_VALUES = {
  'cloud.billingAccount': ACCOUNT,
  'cloud.organizationId': '123456789',
  'analytics.providers.google.accountId': '1112223',
  'analytics.providers.tiktok.appId': '7300000000000000000',
  'certificates.providers.apple.bundleIdPrefix': 'com.fixtureco',
  'domain.providers': { namecheap: {} },
  'brand.address': { line1: '500 Fixture Ave', city: 'Testville', region: 'CA', postalCode: '90210', country: 'USA' },
  'targets.extension.listings.chrome.publisher': 'fixture-publisher',
};

// Each turns something on by being there, so at the company it would for every brand
const BRAND_VALUES = {
  'analytics.providers.meta.accountId': 'act_1',
  'analytics.providers.tiktok.accountId': '7',
  'advertising.providers.adsense.client': 'ca-pub-1',
  'domain.email.providers': { cloudflare: {} },
  'domain.email.forwarding': [{ from: 'support', to: 'owner@example.com' }],
  'monitoring.providers.sentry.org': 'fixture-org',
};

const BRAND_KEYS = [
  // Turns something on
  'SENDGRID_API_KEY', 'BEEHIIV_API_KEY', 'META_ACCESS_TOKEN', 'TIKTOK_ACCESS_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY',
  // Opens the brand's own account
  'RECAPTCHA_SECRET_KEY', 'STRIPE_SECRET_KEY', 'PAYPAL_CLIENT_SECRET', 'CHARGEBEE_API_KEY', 'COINBASE_COMMERCE_API_KEY',
];

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** A company on a machine of the case's own, with no credential of the shell's. */
const machine = (layer) => companyMachine(layer, { base: ownEnv(CREDENTIAL_NAMES) });

/** A brand's root, its file holding `extra` beside its name and its company's. */
function stageBrand(id, extra = {}, company = 'fixture-co') {
  return makeBrandRoot(`${JSON.stringify({
    brand: { id, name: `Brand ${id}`, url: `https://${id}.test` },
    ...(company ? { company: { id: company } } : {}),
    targets: { web: { type: 'web' }, extension: { type: 'extension' } },
    ...extra,
  }, null, 2)}\n`);
}

const at = (config, dotted) => dotted.split('.').reduce((node, key) => node?.[key], config);
const authored = (root, dotted) => at(JSON5.parse(readConfigSource(root)), dotted);
const configFile = (root) => path.join(root, 'config', 'omega.json5');
const envFile = (root) => path.join(root, '.env');
const envKeys = (root) => (fs.existsSync(envFile(root)) ? parseEnv(fs.readFileSync(envFile(root), 'utf8')) : {});

/** Google, for a project on the free plan and an account that holds one billing account. */
const freePlan = () => fakeFirebase({
  ...convergedResponses(),
  getProjectBillingInfo: { billingEnabled: false },
  listBillingAccounts: [{ name: ACCOUNT, displayName: 'Fixture Co', open: true }],
  linkBillingAccount: {},
});

const billing = (run, firebaseApi) => ensureBilling({ ...run, firebaseApi, changes: [], projectId: `${run.brandId}-prod` });

/** At the billing question, pick the one account there is. */
async function pickAccount(tty) {
  await tty.answer('Set up now?', '\r');
  await tty.answer('Select Billing account:', '\r');
}

describe('company-answers', () => {
  // ─── Saved once, for the company ─────────────────────────────────────────────
  test('a billing account picked in one brand is saved for its company, and the next brand links it with no question', async (t) => {
    const { env, companyRoot } = machine();
    const [first, second] = [stageBrand('one'), stageBrand('two')];
    const before = [first, second].map(readConfigSource);
    const lines = captureConsole(t);
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const running = billing(brandRun(first, env), freePlan());
    await pickAccount(tty);
    await running;
    tty.close();

    assert.strictEqual(authored(companyRoot, 'cloud.billingAccount'), ACCOUNT);
    const printed = stripVTControlCharacters(lines.join('\n'));
    assert.ok(printed.includes(`the company omega.json5 (${configFile(companyRoot)}) ← cloud.billingAccount, for every brand of it`), printed);

    // No terminal: a question here would end the step with nothing linked
    const google = freePlan();
    await billing(brandRun(second, env), google);

    assert.deepStrictEqual(google.mutations(), [{ method: 'linkBillingAccount', args: ['two-prod', ACCOUNT] }]);
    assert.deepStrictEqual([first, second].map(readConfigSource), before, 'neither brand holds a line of its own');
  });

  test('a Cloudflare token pasted in one brand is saved for its company, that run goes on with it, and the next brand is not asked', async (t) => {
    const { env, companyRoot } = machine();
    const [first, second] = [stageBrand('one'), stageBrand('two')];
    const lines = captureConsole(t);
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = brandRun(first, env);
    const asking = requestServiceInput(run, serviceInputSpec('edge'), { prompt: { pressEnterToOpen: async () => true } });
    await tty.answer('Set up now?', '\r');
    await tty.answer('Paste CLOUDFLARE_TOKEN', 'cf-made-up\r');

    assert.strictEqual(await asking, null, 'the service goes on');
    tty.close();
    assert.strictEqual(run.options.env.CLOUDFLARE_TOKEN, 'cf-made-up');
    assert.strictEqual(envKeys(companyRoot).CLOUDFLARE_TOKEN, 'cf-made-up');
    assert.strictEqual(fs.existsSync(envFile(first)), false);
    const printed = stripVTControlCharacters(lines.join('\n'));
    assert.ok(printed.includes(`CLOUDFLARE_TOKEN saved to the company .env (${envFile(companyRoot)}), for every brand of it`), printed);

    assert.strictEqual(await requestServiceInput(brandRun(second, env), serviceInputSpec('edge')), null);
  });

  test('each shared value lands in the company\'s file at its own path, and the brand\'s file stays as it was', (t) => {
    captureConsole(t);

    for (const [name, value] of Object.entries(SHARED_VALUES)) {
      const { env, companyRoot } = machine();
      const root = stageBrand('one');
      const before = readConfigSource(root);

      assert.deepStrictEqual(writeBrandConfig(brandRun(root, env), { [name]: value }), [name]);
      assert.deepStrictEqual(authored(companyRoot, name), value, name);
      assert.strictEqual(readConfigSource(root), before, name);
    }
  });

  test('one call with a shared value and one of the brand\'s own writes each to its file, and answers both paths', (t) => {
    captureConsole(t);
    const { env, companyRoot } = machine();
    const root = stageBrand('one');

    const written = writeBrandConfig(brandRun(root, env), { 'cloud.billingAccount': ACCOUNT, 'cloud.supportEmail': 'help@one.test' });

    assert.deepStrictEqual([...written].sort(), ['cloud.billingAccount', 'cloud.supportEmail']);
    assert.deepStrictEqual(authored(companyRoot, 'cloud'), { billingAccount: ACCOUNT });
    assert.deepStrictEqual(authored(root, 'cloud'), { supportEmail: 'help@one.test' });
  });

  test('a Chrome publisher saved for the company gives a brand with no extension neither an error nor a target', (t) => {
    captureConsole(t);
    const { env } = machine();
    writeBrandConfig(brandRun(stageBrand('one'), env), { 'targets.extension.listings.chrome.publisher': 'fixture-publisher' });

    const { brand } = brandRun(stageBrand('two', { targets: { web: { type: 'web' } } }), env);

    assert.strictEqual(brand.configError, null);
    assert.deepStrictEqual(brand.configErrors, []);
    assert.deepStrictEqual(brand.enabledTargets, ['web']);
  });

  test('a company folder with no .env gets one with the first shared key', () => {
    const { env, companyRoot } = machine();
    assert.strictEqual(fs.existsSync(envFile(companyRoot)), false);

    const place = writeEnvValue(brandRun(stageBrand('one'), env), 'SENTRY_AUTH_TOKEN', 'sentry-made-up');

    assert.deepStrictEqual(envKeys(companyRoot), { SENTRY_AUTH_TOKEN: 'sentry-made-up' });
    assert.ok(place.includes(envFile(companyRoot)), place);
  });

  test('the company brand saves a shared value and a shared key in its company folder, not in its own files', (t) => {
    captureConsole(t);
    const { env, companyRoot } = machine();
    const root = path.dirname(companyRoot);
    const before = readConfigSource(root);

    writeBrandConfig(brandRun(root, env), { 'cloud.billingAccount': ACCOUNT });
    writeEnvValue(brandRun(root, env), 'CLOUDFLARE_TOKEN', 'cf-made-up');

    assert.strictEqual(authored(companyRoot, 'cloud.billingAccount'), ACCOUNT);
    assert.deepStrictEqual(envKeys(companyRoot), { CLOUDFLARE_TOKEN: 'cf-made-up' });
    assert.strictEqual(readConfigSource(root), before);
    assert.strictEqual(fs.existsSync(envFile(root)), false);
  });

  // ─── Kept in the brand ───────────────────────────────────────────────────────
  test('"stay on the free plan" is the brand\'s own answer, and its company keeps none', (t) => {
    captureConsole(t);
    const { env, companyRoot } = machine();
    const before = readConfigSource(companyRoot);
    const root = stageBrand('one');

    writeBrandConfig(brandRun(root, env), { 'cloud.billingAccount': false });

    assert.strictEqual(authored(root, 'cloud.billingAccount'), false);
    assert.strictEqual(readConfigSource(companyRoot), before);
  });

  test('a path the brand\'s own file holds, even as null, is answered there', (t) => {
    captureConsole(t);
    const { env, companyRoot } = machine();
    const before = readConfigSource(companyRoot);
    const root = stageBrand('one', { cloud: { billingAccount: null } });

    writeBrandConfig(brandRun(root, env), { 'cloud.billingAccount': ACCOUNT });

    assert.strictEqual(authored(root, 'cloud.billingAccount'), ACCOUNT);
    assert.strictEqual(readConfigSource(companyRoot), before);
  });

  test('a value that would turn something on for every brand stays in the brand', (t) => {
    captureConsole(t);
    const { env, companyRoot } = machine();
    const before = readConfigSource(companyRoot);

    for (const [name, value] of Object.entries(BRAND_VALUES)) {
      const root = stageBrand('one');
      writeBrandConfig(brandRun(root, env), { [name]: value });
      assert.deepStrictEqual(authored(root, name), value, name);
      assert.strictEqual(readConfigSource(companyRoot), before, name);
    }
  });

  test('a key that turns something on, or opens the brand\'s own account, is saved in the brand', () => {
    const { env, companyRoot } = machine();
    const root = stageBrand('one');

    for (const name of BRAND_KEYS) {
      assert.match(writeEnvValue(brandRun(root, env), name, `made-up-${name}`), /brand \.env/, name);
    }

    assert.deepStrictEqual(envKeys(root), Object.fromEntries(BRAND_KEYS.map((name) => [name, `made-up-${name}`])));
    assert.strictEqual(fs.existsSync(envFile(companyRoot)), false);
  });

  test('a shared value stays in the brand when no company file here can hold it', (t) => {
    captureConsole(t, ['log', 'warn']);
    const settings = {
      'no company': () => stageBrand('one', {}, null),
      'a company that is not on this machine': () => stageBrand('one', {}, 'nowhere-co'),
      'a company folder with no config': ({ companyRoot }) => {
        fs.rmSync(path.join(companyRoot, 'config'), { recursive: true });
        return stageBrand('one');
      },
    };

    for (const [label, stage] of Object.entries(settings)) {
      const world = machine();
      const root = stage(world);
      writeBrandConfig(brandRun(root, world.env), { 'cloud.billingAccount': ACCOUNT });
      assert.strictEqual(authored(root, 'cloud.billingAccount'), ACCOUNT, label);
    }

    // A typo in the company's file is no missing file: it stops the save, and names the file
    const { env, companyRoot } = machine();
    const run = brandRun(stageBrand('one'), env);
    fs.writeFileSync(configFile(companyRoot), '{ cloud: ');
    assert.throws(() => writeBrandConfig(run, { 'cloud.billingAccount': ACCOUNT }), (error) => error.message.includes(configFile(companyRoot)));
  });

  test('a shared value under a section its company turned off is saved in the brand that turned it back on', (t) => {
    captureConsole(t);
    const sections = {
      'analytics.providers.tiktok.appId': (tiktok) => ({ analytics: { providers: { tiktok } } }),
      'certificates.providers.apple.bundleIdPrefix': (apple) => ({ certificates: { providers: { apple } } }),
      'domain.providers': (domain) => ({ domain }),
    };

    for (const [name, section] of Object.entries(sections)) {
      const { env, companyRoot } = machine(JSON.stringify(section(false)));
      const before = readConfigSource(companyRoot);
      const root = stageBrand('one', section({}));

      assert.deepStrictEqual(writeBrandConfig(brandRun(root, env), { [name]: SHARED_VALUES[name] }), [name]);

      assert.deepStrictEqual(authored(root, name), SHARED_VALUES[name], name);
      assert.strictEqual(readConfigSource(companyRoot), before, name);
    }
  });

  // ─── Two answers, and no answer lost ─────────────────────────────────────────
  test('a brand with a billing account of its own links that one, with no question and no write to either file', async (t) => {
    captureConsole(t);
    const { env, companyRoot } = machine(JSON.stringify({ cloud: { billingAccount: ACCOUNT } }));
    const root = stageBrand('one', { cloud: { billingAccount: 'billingAccounts/OWN-1' } });
    const before = [root, companyRoot].map(readConfigSource);
    const google = freePlan();

    // No terminal: a question here would end the step with nothing linked
    await billing(brandRun(root, env), google);

    assert.deepStrictEqual(google.mutations(), [{ method: 'linkBillingAccount', args: ['one-prod', 'billingAccounts/OWN-1'] }]);
    assert.deepStrictEqual([root, companyRoot].map(readConfigSource), before);
  });

  test('a company config nobody can write fails the service with that file\'s name, and the brand gets no copy', { skip: process.getuid?.() === 0 && 'root writes into any file' }, async (t) => {
    captureConsole(t, ['log', 'error']);
    const { env, companyRoot } = machine();
    const root = stageBrand('one', { cloud: { shared: false, config: { projectId: 'fixture-proj' } } });
    const before = readConfigSource(root);
    fs.chmodSync(configFile(companyRoot), 0o444);
    const google = freePlan();
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const { brandConfig, ...run } = brandRun(root, env);
    const running = runService(brandConfig, { ...run, firebase: google, operations: OPERATIONS.cloud.filter(({ name }) => name === 'billing') });
    await pickAccount(tty);
    const result = await running;

    assert.strictEqual(result.status, 'error');
    assert.ok(result.error.includes(configFile(companyRoot)), result.error);
    assert.strictEqual(readConfigSource(root), before);
    assert.deepStrictEqual(google.mutations(), []);
  });

  test('a dry run names the company\'s file for a shared value and writes nothing', (t) => {
    const lines = captureConsole(t);
    const { env, companyRoot } = machine();
    const root = stageBrand('one');
    const before = [root, companyRoot].map(readConfigSource);

    writeBrandConfig(brandRun(root, env, { dryRun: true }), { 'cloud.billingAccount': ACCOUNT });

    const printed = stripVTControlCharacters(lines.join('\n'));
    assert.ok(printed.includes(configFile(companyRoot)), printed);
    assert.deepStrictEqual([root, companyRoot].map(readConfigSource), before);
  });
});
