/**
 * The edge service's `workers` operation, driven directly over a temp brand
 * root and the recording fake: a script resolves from the brand's
 * `workers/`, then the company tree's, then the framework's, a script in none
 * rejects before any request, and `secrets` ride the upload as `secret_text`
 * bindings read from the brand environment beside the `plain_text` ones.
 * On an account other projects share, a worker or route goes only when it is
 * this brand's: its one `omega:` tag is `omega:<brand.id>`.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, applyEnv, escapeRegex, captureConsole } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');
const { recordBrand } = require('@omega.js/config');

const { ZONE, brandConfig, fakeApi, handlerContext } = require('../../lib/edge-fixture.js');
const ensureWorkers = require('../../../src/services/edge/ensure/workers.js');

// Tests must never see a real token from the shell environment
applyEnv({ CLOUDFLARE_TOKEN: undefined });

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
function contextWith(config, api, brandWorkers = {}, options = {}) {
  const context = handlerContext(config, api, { options, brandId: 'fixture-brand' });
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

const BRAND_TAG = 'omega:fixture-brand';
const SCRIPTS = '/accounts/acct-1/workers/scripts';
const ROUTES = '/zones/zone-1/workers/routes';

/**
 * An account this brand shares with other projects, as Cloudflare lists it:
 * the worker config names, one with no tag, one only this brand's, one of
 * another brand, one two brands share, and a route to each kind.
 */
function sharedAccount() {
  return {
    workers: [
      { id: 'api-proxy', tags: ['team-a'] },
      { id: 'legacy-worker' },
      { id: 'retired', tags: [BRAND_TAG] },
      { id: 'other-brand-worker', tags: ['omega:other-brand'] },
      { id: 'shared-worker', tags: [BRAND_TAG, 'omega:other-brand'] },
    ],
    routes: [
      { id: 'r-configured', pattern: 'api.fixture-brand.test/x*', script: 'api-proxy' },
      { id: 'r-stale', pattern: 'api.fixture-brand.test/old*', script: 'api-proxy' },
      { id: 'r-retired', pattern: 'old.fixture-brand.test/*', script: 'retired' },
      { id: 'r-legacy', pattern: 'legacy.fixture-brand.test/*', script: 'legacy-worker' },
      { id: 'r-bare', pattern: 'static.fixture-brand.test/*' },
    ],
  };
}

/** The recording fake over `account`, answering every write the step could send. */
function accountApi(account) {
  const responses = {
    'GET /accounts': [{ id: 'acct-1' }],
    'GET /zones/zone-1': { ...ZONE, account: { id: 'acct-1', name: 'Fixture Account' } },
    [`GET ${SCRIPTS}`]: account.workers,
    [`GET ${ROUTES}`]: account.routes,
    [`POST ${ROUTES}`]: { id: 'r-new' },
  };
  for (const worker of account.workers) {
    responses[`PUT ${SCRIPTS}/${worker.id}`] = { id: worker.id };
    responses[`DELETE ${SCRIPTS}/${worker.id}`] = null;
  }
  for (const route of account.routes) {
    responses[`PUT ${ROUTES}/${route.id}`] = route;
    responses[`DELETE ${ROUTES}/${route.id}`] = null;
  }
  return fakeApi({ zones: [ZONE], responses });
}

/** One run of the step over the shared account, config naming `api-proxy` alone. */
async function runShared(t, options = {}) {
  const api = accountApi(sharedAccount());
  const config = configWith({ name: 'api-proxy', script: 'omega-api-proxy.js', env: {} });
  const lines = captureConsole(t);

  const result = await ensureWorkers(contextWith(config, api, { 'omega-api-proxy.js': BRAND_PROXY }, options));

  return { api, result, printed: lines.map(stripVTControlCharacters).join('\n') };
}

const deleted = (api) => api.calls.filter((call) => call.method === 'DELETE').map((call) => call.endpoint);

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
    const frameworkProxy = jetpack.read(join(__dirname, '..', '..', '..', 'src', 'services', 'edge', 'workers', 'omega-api-proxy.js'));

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
    const api = workerApi('token-service');
    const config = configWith({
      name: 'token-service', script: 'token-service.js', env: { MODE: 'live' }, secrets: [SECRET_KEY],
    });
    const env = ownEnv({ [SECRET_KEY]: 'pem-base64' });

    await ensureWorkers(contextWith(config, api, { 'token-service.js': TOKEN_SERVICE }, { env }));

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

  test('workers: a-listed-secret-with-no-value-rejects-naming-the-key', async () => {
    const api = workerApi('token-service');
    const config = configWith({ name: 'token-service', script: 'token-service.js', secrets: [SECRET_KEY] });
    const context = contextWith(config, api, { 'token-service.js': TOKEN_SERVICE }, { env: ownEnv([SECRET_KEY]) });

    await assert.rejects(ensureWorkers(context), { message: /Worker token-service: secret WORKKIT_APP_PRIVATE_KEY is not set in the brand \.env/ });
    assert.deepStrictEqual(api.calls, [], 'no request was sent');
  });

  // ─── What the step may delete ────────────────────────────────────────────────
  test('workers: an untagged worker config does not name gets no delete, and the run names it', async (t) => {
    const { api, printed } = await runShared(t);

    assert.ok(!deleted(api).includes(`${SCRIPTS}/legacy-worker`), 'a worker with no mark may be another project\'s');
    assert.match(printed, /legacy-worker/);
  });

  test('workers: a worker whose only omega tag is this brand\'s, dropped from config, goes with its route', async (t) => {
    const { api } = await runShared(t);

    assert.ok(deleted(api).includes(`${SCRIPTS}/retired`));
    assert.ok(deleted(api).includes(`${ROUTES}/r-retired`));
  });

  test('workers: a worker tagged for another brand, or for two brands, stays', async (t) => {
    const { api } = await runShared(t);

    assert.ok(!deleted(api).includes(`${SCRIPTS}/other-brand-worker`));
    assert.ok(!deleted(api).includes(`${SCRIPTS}/shared-worker`));
  });

  test('workers: the upload keeps the worker\'s own tags and adds the brand\'s', async (t) => {
    const { api } = await runShared(t);

    const call = upload(api, 'api-proxy');
    assert.ok(call, 'the step uploaded the configured worker');
    assert.deepStrictEqual(JSON.parse(call.form.get('metadata')).tags.toSorted(), [BRAND_TAG, 'team-a']);
  });

  test('workers: a route to a worker omega does not own stays, an old route to a configured worker goes', async (t) => {
    const { api } = await runShared(t);

    assert.ok(!deleted(api).includes(`${ROUTES}/r-legacy`), 'its worker carries no mark');
    assert.ok(!deleted(api).includes(`${ROUTES}/r-bare`), 'it runs no worker at all');
    assert.ok(deleted(api).includes(`${ROUTES}/r-stale`));
  });

  test('workers: a dry run plans only the owned removals and writes nothing', async (t) => {
    const { api, result, printed } = await runShared(t, { dryRun: true });

    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(result.output.workers.planned.deleteWorkers, 1, 'retired alone');
    assert.strictEqual(result.output.workers.planned.deleteRoutes, 2, 'the retired worker\'s route and the old api-proxy route');
    // The plan's `remove worker` and `remove route` lines are what a dry run documents
    const planned = [...printed.matchAll(/remove (?:worker|route) (\S+)/g)].map((match) => match[1]).toSorted();
    assert.deepStrictEqual(planned, ['api.fixture-brand.test/old*', 'old.fixture-brand.test/*', 'retired']);
  });
});
