/**
 * The edge service's `workers` operation, driven directly over a temp brand
 * root and the recording fake: a script resolves from the brand's
 * `workers/`, then the company tree's, then the framework's, a script in none
 * rejects before any request, and `secrets` ride the upload as `secret_text`
 * bindings read from the brand environment beside the `plain_text` ones.
 * The zone's routes are config's whole list, so any other route goes; a
 * worker lives on the whole account, so it goes only when its one `omega:`
 * tag is `omega:<brand.id>`.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, applyEnv, escapeRegex, captureConsole } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');
const { recordBrand } = require('@omega.js/config');

const { ZONE, brandConfig, fakeApi, handlerContext, runOnly, forbidden, removedNames } = require('../../lib/edge-fixture.js');
const { operationsOf, assertRefusedAlone, wordsOf } = require('../../lib/changes.js');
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

/** The recording fake over `account`, answering every write the step could send; `overrides` replace answers, and each write is put to `refuse`. */
function accountApi(account, overrides = {}, refuse = undefined) {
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
  return fakeApi({ zones: [ZONE], responses: { ...responses, ...overrides }, refuse });
}

/** A config naming `api-proxy` alone, its script in the brand's `workers/`. */
const proxyContext = (api, options = {}) => contextWith(
  configWith({ name: 'api-proxy', script: 'omega-api-proxy.js', env: {} }), api, { 'omega-api-proxy.js': BRAND_PROXY }, options,
);

/** One run of the step over the shared account, config naming `api-proxy` alone. */
async function runShared(t, options = {}) {
  const api = accountApi(sharedAccount());
  const lines = captureConsole(t);
  const context = proxyContext(api, options);

  await ensureWorkers(context);

  return { api, changes: context.changes, removed: removedNames(lines) };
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

  // The brand's config names no company, so only the folder handed in can answer
  test('workers: a company folder handed in supplies a script the brand lacks', async () => {
    const api = workerApi('shared');
    const context = contextWith(configWith({ name: 'shared', script: 'shared.js', env: {} }), api);
    const companyRoot = mkTmp('omega-workers-handed-');
    jetpack.write(join(companyRoot, 'workers', 'shared.js'), COMPANY_SHARED);

    await ensureWorkers({ ...context, companyRoot });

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

  test('workers: a list naming one worker twice rejects naming it, before any request', async () => {
    const api = workerApi('api-proxy');
    const config = brandConfig();
    config.edge.providers.cloudflare.workers = [
      { name: 'api-proxy', script: 'omega-api-proxy.js', route: 'api.{ domain }/x*' },
      { name: 'api-proxy', script: 'omega-api-proxy.js', route: 'api.{ domain }/y*' },
    ];

    await assert.rejects(ensureWorkers(contextWith(config, api, { 'omega-api-proxy.js': BRAND_PROXY })), {
      message: 'config names the worker "api-proxy" twice: a worker is matched by its name, so each name appears once in the list',
    });
    assert.deepStrictEqual(api.calls, [], 'no request was sent');
  });

  test('workers: two workers whose routes are one pattern once the domain is filled in reject naming the pattern, before any request', async () => {
    const api = workerApi('api-proxy');
    const config = brandConfig();
    config.edge.providers.cloudflare.workers = [
      { name: 'api-proxy', script: 'omega-api-proxy.js', route: 'api.{ domain }/x*' },
      { name: 'token-service', script: 'token-service.js', route: 'api.fixture-brand.test/x*' },
    ];

    await assert.rejects(ensureWorkers(contextWith(config, api, { 'omega-api-proxy.js': BRAND_PROXY, 'token-service.js': TOKEN_SERVICE })), {
      message: 'config names the route "api.fixture-brand.test/x*" twice: a route is matched by its pattern, so each pattern appears once in the list',
    });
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
  test('workers: a route to an untagged worker and a route to no worker are deleted, and the worker stays', async (t) => {
    const { api } = await runShared(t);

    assert.ok(deleted(api).includes(`${ROUTES}/r-legacy`), 'the zone\'s routes are config\'s whole list');
    assert.ok(deleted(api).includes(`${ROUTES}/r-bare`));
    assert.ok(!deleted(api).includes(`${SCRIPTS}/legacy-worker`), 'a worker with no mark may be another project\'s');
  });

  test('workers: a worker whose only omega tag is this brand\'s, dropped from config, goes after its route', async (t) => {
    const { api } = await runShared(t);

    const order = deleted(api);
    assert.ok(order.includes(`${SCRIPTS}/retired`));
    assert.ok(order.includes(`${ROUTES}/r-retired`));
    assert.ok(order.indexOf(`${ROUTES}/r-retired`) < order.indexOf(`${SCRIPTS}/retired`), 'the route goes before its worker');
  });

  test('workers: a worker tagged for another brand, for two brands, or with no tag gets no delete', async (t) => {
    const { api } = await runShared(t);

    for (const id of ['other-brand-worker', 'shared-worker', 'legacy-worker']) {
      assert.ok(!deleted(api).includes(`${SCRIPTS}/${id}`), `${id} was deleted`);
    }
  });

  test('workers: the upload keeps the worker\'s own tags and adds the brand\'s', async (t) => {
    const { api } = await runShared(t);

    const call = upload(api, 'api-proxy');
    assert.ok(call, 'the step uploaded the configured worker');
    assert.deepStrictEqual(JSON.parse(call.form.get('metadata')).tags.toSorted(), [BRAND_TAG, 'team-a']);
  });

  test('workers: a config naming no worker deletes every route on the zone and the worker only this brand tagged', async () => {
    const shapes = { empty: (cloudflare) => { cloudflare.workers = []; }, unset: (cloudflare) => { delete cloudflare.workers; } };

    for (const [shape, configure] of Object.entries(shapes)) {
      const account = sharedAccount();
      const api = accountApi(account);
      const config = brandConfig();
      configure(config.edge.providers.cloudflare);

      await ensureWorkers(contextWith(config, api));

      const expected = [...account.routes.map((route) => `${ROUTES}/${route.id}`), `${SCRIPTS}/retired`].toSorted();
      assert.deepStrictEqual(deleted(api).toSorted(), expected, `${shape} workers`);
    }
  });

  for (const [list, read, name, without] of [
    ['the account\'s workers', `GET ${SCRIPTS}`, 'Account > Workers Scripts > Edit', 'upload or remove a worker'],
    ['the zone\'s routes', `GET ${ROUTES}`, 'Zone > Workers Routes > Edit', 'write the worker routes'],
  ]) {
    test(`workers: a refused read of ${list} fails the step with the line for that permission, and nothing is written`, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const api = accountApi(sharedAccount(), { [read]: forbidden });

      const { failed } = await runOnly('workers', configWith({ name: 'api-proxy', script: 'omega-api-proxy.js', env: {} }), api);

      assert.deepStrictEqual(operationsOf(failed), ['workers']);
      assert.ok(failed[0].reason.startsWith(`CLOUDFLARE_TOKEN is missing the permission "${name}": without it omega cannot ${without}. `), failed[0].reason);
      assert.deepStrictEqual(api.mutations(), []);
    });
  }

  test('workers: one worker Cloudflare refuses fails the step by name and gets no route, and the other worker and its route are made', async (t) => {
    captureConsole(t);
    const config = brandConfig();
    // Both scripts are the framework's own, so the brand root holds none
    config.edge.providers.cloudflare.workers = ['api-proxy', 'admin-proxy'].map((name) => ({
      name, script: 'omega-api-proxy.js', route: `${name}.{ domain }/*`, env: {},
    }));
    const api = accountApi({ workers: [], routes: [] }, { [`PUT ${SCRIPTS}/admin-proxy`]: { id: 'admin-proxy' } });
    api.responses[`PUT ${SCRIPTS}/api-proxy`] = forbidden;

    const result = await runOnly('workers', config, api);

    assertRefusedAlone(result, 'workers', /Authentication error/);
    const [refused, ...others] = wordsOf(result, 'failed');
    assert.deepStrictEqual(others, []);
    assert.match(refused, /api-proxy/);
    assert.ok(upload(api, 'admin-proxy'), 'the other worker was sent');
    const routed = api.mutations().filter(({ endpoint }) => endpoint === ROUTES).map(({ body }) => body.script);
    assert.deepStrictEqual(routed, ['admin-proxy'], 'a route builds on its worker');
  });

  // The brand's worker has a new name: the old one serves the live route and one config dropped
  for (const [refused, refuse, stays] of [
    ['nothing', () => {}, false],
    ['the new worker', ({ endpoint }) => { if (endpoint === `${SCRIPTS}/new-proxy`) forbidden(); }, true],
    ['the change of its route', ({ method, endpoint }) => { if (endpoint.startsWith(ROUTES) && method !== 'DELETE') forbidden(); }, true],
    ['the removal of the old route', ({ method, endpoint }) => { if (endpoint.startsWith(ROUTES) && method === 'DELETE') forbidden(); }, true],
  ]) {
    test(`workers: a worker with a new name, ${refused} refused: the old worker ${stays ? 'stays while a route still names it' : 'goes'}`, async (t) => {
      captureConsole(t);
      const api = accountApi({
        workers: [{ id: 'old-proxy', tags: [BRAND_TAG] }],
        routes: [
          { id: 'r-live', pattern: 'api.fixture-brand.test/x*', script: 'old-proxy' },
          { id: 'r-dropped', pattern: 'api.fixture-brand.test/old*', script: 'old-proxy' },
        ],
      }, { [`PUT ${SCRIPTS}/new-proxy`]: { id: 'new-proxy' } }, refuse);

      const result = await runOnly('workers', configWith({ name: 'new-proxy', script: 'omega-api-proxy.js', env: {} }), api);

      assert.strictEqual(deleted(api).includes(`${SCRIPTS}/old-proxy`), !stays);
      if (stays) assertRefusedAlone(result, 'workers', /Authentication error/);
      else assert.strictEqual(result.status, 'success');
    });
  }

  test('workers: a dry run plans every route config does not name and the worker only this brand tagged, writing nothing', async (t) => {
    const { api, changes, removed } = await runShared(t, { dryRun: true });

    assert.deepStrictEqual(api.mutations(), []);
    // Every route but the configured one, the worker `retired`, and the upload each run makes
    assert.deepStrictEqual(changes.map(({ status }) => status), Array(6).fill('planned'));
    assert.strictEqual(removed.length, 1, 'one removed line');
    assert.deepStrictEqual(removed[0].toSorted(), [
      'route api.fixture-brand.test/old*',
      'route legacy.fixture-brand.test/*',
      'route old.fixture-brand.test/*',
      'route static.fixture-brand.test/*',
      'worker retired',
    ]);
  });
});
