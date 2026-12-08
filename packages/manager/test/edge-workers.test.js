/**
 * The edge service's `workers` operation, driven directly over a temp brand
 * root and the recording fake: a script resolves from the brand's
 * `workers/`, then the company tree's, then the framework's, a script in none
 * rejects before any request, and `secrets` ride the upload as `secret_text`
 * bindings read from the brand environment beside the `plain_text` ones.
 */
const assert = require('node:assert/strict');
const { describe, test, after, mkTmp, withEnv, applyEnv } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const jetpack = require('fs-jetpack');
const { recordBrand } = require('@omega.js/config');

// The machine registry is per-machine state: fixtures write into a temp home
require('@omega.js/devkit/test/temp-home');

const { ZONE, brandConfig, fakeApi, handlerContext } = require('./lib/edge-fixture.js');
const ensureWorkers = require('../src/services/edge/ensure/workers.js');

// Tests must never see a real token from the shell environment
after(applyEnv({ CLOUDFLARE_TOKEN: undefined }));

const SECRET_KEY = 'WORKKIT_APP_PRIVATE_KEY';
const BRAND_PROXY = "export default { fetch() { return new Response('brand'); } }";
const TOKEN_SERVICE = "export default { fetch() { return new Response('token'); } }";
const COMPANY_SHARED = "export default { fetch() { return new Response('company'); } }";

/** Every read the step makes on an empty account, and the two writes it makes. */
function workerApi(name) {
  return fakeApi({
    zones: [ZONE],
    responses: {
      'GET /accounts': [{ id: 'acct-1' }],
      'GET /zones/zone-1': { ...ZONE, account: { id: 'acct-1', name: 'Fixture Account' } },
      'GET /accounts/acct-1/workers/scripts': [],
      'GET /zones/zone-1/workers/routes': [],
      [`PUT /accounts/acct-1/workers/scripts/${name}`]: { id: name },
      'POST /zones/zone-1/workers/routes': { id: 'r1' },
    },
  });
}

/** A config whose one worker is `worker`, routed under the brand domain. */
function configWith(worker) {
  const config = brandConfig();
  config.edge.providers.cloudflare.workers = [{ route: 'api.{ domain }/x*', ...worker }];
  return config;
}

/** A handler context whose brand root holds `workers/<file>` for each entry. */
function contextWith(config, api, brandWorkers = {}) {
  const context = handlerContext(config, api);
  for (const [file, content] of Object.entries(brandWorkers)) {
    jetpack.write(join(context.brandRoot, 'workers', file), content);
  }
  return context;
}

/**
 * The company brand, its `company/workers/<file>` for each entry, and the
 * brand's ONE key naming it.
 */
function stageCompany(brandRoot, companyWorkers) {
  const companyBrandRoot = mkTmp('omega-workers-company-');
  for (const [file, content] of Object.entries(companyWorkers)) {
    jetpack.write(join(companyBrandRoot, 'company', 'workers', file), content);
  }

  jetpack.write(join(brandRoot, 'config', 'omega.json5'), {
    brand: { id: 'fixture-brand', url: 'https://fixture-brand.test' },
    company: { id: 'fixture-co' },
  });
  // The line the company brand's own run writes, nobody maintains it
  recordBrand({ id: 'fixture-co', root: companyBrandRoot, name: 'Fixture Co', url: 'https://fixture-co.test' });
}

const upload = (api, name) => api.call('PUT', `/accounts/acct-1/workers/scripts/${name}`);

describe('edge-workers', () => {
  test('workers: brand-workers-folder-wins-over-the-framework-file', async () => {
    const api = workerApi('api-proxy');
    const config = configWith({ name: 'api-proxy', script: 'omega-api-proxy.js', env: {} });

    await ensureWorkers(contextWith(config, api, { 'omega-api-proxy.js': BRAND_PROXY }));

    const call = upload(api, 'api-proxy');
    assert.ok(call, 'the step uploaded the script');
    assert.strictEqual(await call.form.get('index.js').text(), BRAND_PROXY);
  });

  test('workers: the-company-tree-supplies-a-script-the-brand-lacks', async () => {
    const api = workerApi('shared');
    const config = configWith({ name: 'shared', script: 'shared.js', env: {} });
    const context = contextWith(config, api);
    stageCompany(context.brandRoot, { 'shared.js': COMPANY_SHARED });

    await ensureWorkers(context);

    const call = upload(api, 'shared');
    assert.ok(call, 'the step uploaded the script');
    assert.strictEqual(await call.form.get('index.js').text(), COMPANY_SHARED);
  });

  test('workers: the-framework-file-serves-when-the-brand-and-company-lack-it', async () => {
    const api = workerApi('api-proxy');
    const config = configWith({ name: 'api-proxy', script: 'omega-api-proxy.js', env: {} });
    const context = contextWith(config, api);
    stageCompany(context.brandRoot, {});
    // The framework file is the fixture, so its bytes are the expectation
    const frameworkProxy = jetpack.read(join(__dirname, '..', 'src', 'services', 'edge', 'workers', 'omega-api-proxy.js'));

    await ensureWorkers(context);

    const call = upload(api, 'api-proxy');
    assert.ok(call, 'the step uploaded the script');
    assert.strictEqual(await call.form.get('index.js').text(), frameworkProxy);
  });

  test('workers: a-script-in-no-tier-rejects-before-any-request', async () => {
    const api = workerApi('ghost');
    const config = configWith({ name: 'ghost', script: 'missing.js' });
    const context = contextWith(config, api);
    const brandRoot = escapeRegex(context.brandRoot);

    await assert.rejects(ensureWorkers(context), { message: new RegExp(
      `Worker script not found: missing\\.js \\(looked in ${brandRoot}/workers/missing\\.js, the company tree, and .*src/services/edge/workers/missing\\.js\\)`,
    ) });
    assert.deepStrictEqual(api.calls, [], 'no request was sent');
  });

  test('workers: secrets-ride-as-secret_text-bindings-beside-env-plain_text', async () => {
    await withEnv({ [SECRET_KEY]: 'pem-base64' }, async () => {
      const api = workerApi('token-service');
      const config = configWith({
        name: 'token-service', script: 'token-service.js', env: { MODE: 'live' }, secrets: [SECRET_KEY],
      });

      await ensureWorkers(contextWith(config, api, { 'token-service.js': TOKEN_SERVICE }));

      const call = upload(api, 'token-service');
      assert.ok(call, 'the step uploaded the script');
      const metadata = JSON.parse(call.form.get('metadata'));
      assert.strictEqual(metadata.main_module, 'index.js');
      assert.deepStrictEqual(metadata.bindings, [
        { type: 'plain_text', name: 'FUNCTIONS_REGION', text: 'us-central1' },
        { type: 'plain_text', name: 'MODE', text: 'live' },
        { type: 'secret_text', name: SECRET_KEY, text: 'pem-base64' },
      ]);
      assert.strictEqual(await call.form.get('index.js').text(), TOKEN_SERVICE);
    });
  });

  test('workers: a-listed-secret-with-no-value-rejects-naming-the-key', async (t) => {
    t.after(applyEnv({ [SECRET_KEY]: undefined }));
    const api = workerApi('token-service');
    const config = configWith({ name: 'token-service', script: 'token-service.js', secrets: [SECRET_KEY] });

    await assert.rejects(ensureWorkers(contextWith(config, api, { 'token-service.js': TOKEN_SERVICE })), { message: /Worker token-service: secret WORKKIT_APP_PRIVATE_KEY is not set in the brand \.env/ });
    assert.deepStrictEqual(api.calls, [], 'no request was sent');
  });
});
