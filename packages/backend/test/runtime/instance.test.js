/**
 * Test: the package's main export, the Omega instance, and what initialize()
 * leaves on it. A consumer never writes `new`: the export IS the instance.
 *
 *   const omega = require('@omega.js/backend'); omega.initialize({ ... });
 *   module.exports = omega.functions;
 *
 * Every boot is a FRESH `new Omega()` against the bundled fixture, never the
 * singleton, so it never disturbs the runner's instance. The one full boot (no
 * `runnerHost`) signs in with a generated service account under its own app
 * name. The functions it declares are functions.test.js's.
 */
const util = require('node:util');
const omega = require('../../dist/omega/index.js');
const Context = require('../../dist/omega/context.js');
const pipeline = require('../../dist/omega/pipeline.js');
const { User } = require('../../dist/omega/helpers/account.js');
const { bootOmega, bootFull, FIXTURE_DIR } = require('../lib/_boot-omega.js');
const { serveOnce } = require('../lib/_handler-cases.js');
const { ownOmega } = require('../lib/_own-omega.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { readRegistry } = require('../../dist/vendor/config/index.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, applyEnv, writeTree, captureConsole, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RANDOM_ID_8 = /^[A-Za-z0-9]{8}$/;
const API_KEY = /^[A-Za-z0-9]{40,50}$/;

const FULL_BOOT_APP = 'omega-instance-full-boot';

let booted = null;
const fresh = () => (booted = booted || bootOmega());

// Made-up secrets, each a marker no other value holds
const SECRETS = {
  'admin key': 'marker-admin-key-q7',
  'analytics secret': 'marker-analytics-secret-q7',
  'AI key': 'marker-openai-key-q7',
  'whitelisted key': 'marker-whitelisted-key-q7',
};
const CALLER_KEY = 'marker-caller-private-key-q7';
const LINKED_TOKEN = 'marker-linked-access-token-q7';
const UID = 'printed-caller-uid';
const GA_ID = 'G-PRINTED';
const CATALOG = { saves: { name: 'Saves', usage: { pace: false } } };
const PRODUCTS = [{ id: 'basic', name: 'Basic', features: { saves: 1 } }];
const FULL_DEPTH = { depth: Infinity, maxArrayLength: null, maxStringLength: null };
const OMEGA_SUMMARY = ['version', 'brand', 'project', 'cwd'];
const CTX_SUMMARY = ['id', 'tag', 'meta', 'method', 'path', 'uid'];
const AI_REQUEST = { provider: 'openai', messages: [{ role: 'user', content: 'hello there' }] };
const OPENAI_ANSWER = {
  status: 'completed',
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'answered' }] }],
  usage: { input_tokens: 3, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1 },
};

// The OpenAI provider reads its key from the process, so the marker is the process's,
// and every instance env copied from it holds it too
applyEnv({ OPENAI_API_KEY: SECRETS['AI key'] });

const printed = (value) => util.inspect(value, FULL_DEPTH);

// Every secret checked: a failure names each one shown, never prints a value
function assertHides(text, secrets, what) {
  const shown = Object.entries(secrets).filter(([, value]) => text.includes(value)).map(([name]) => name);

  assert.deepStrictEqual(shown, [], `${what} shows the ${shown.join(', ')}`);
}

/**
 * Record the wire for the case: OpenAI and Google are clouds, so each call off this
 * machine is kept and answered, and a loopback call goes through.
 * @returns {Array<{url: URL, authorization: string|null}>} Every call recorded, in order
 */
function recordWire(t) {
  const calls = [];
  const realFetch = globalThis.fetch;

  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input));

    if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return realFetch(input, init);
    calls.push({ url, authorization: new Headers(init.headers).get('authorization') });

    // The check ahead of each text: one verdict for each entry it was sent, none harmful
    if (url.pathname === '/v1/moderations') return Response.json({ results: JSON.parse(init.body).input.map(() => ({ flagged: false })) });

    return Response.json(url.pathname === '/v1/responses' ? OPENAI_ANSWER : {});
  });

  return calls;
}

/** The caller's document, signed in with `privateKey`. */
function callerDoc(privateKey, overrides) {
  return {
    auth: { uid: UID, email: 'caller@test.dev' },
    api: { clientId: 'client-printed', privateKey },
    subscription: { product: { id: 'basic' }, status: 'active' },
    usage: {},
    ...overrides,
  };
}

/** An instance of the case's own over a Firestore of its own, its env holding the secrets. */
async function ownWorld({ docs = {}, env = {} } = {}) {
  const own = await ownFirestore({ docs });

  return ownOmega({
    admin: own.admin,
    config: { features: CATALOG, payment: { products: PRODUCTS }, analytics: { providers: { google: { id: GA_ID } } } },
    env: { OMEGA_ADMIN_KEY: SECRETS['admin key'], GOOGLE_ANALYTICS_SECRET: SECRETS['analytics secret'], ...env },
  });
}

/** A request's ctx, the caller signed in with `key`. */
function requestCtx(instance, key) {
  const req = { method: 'GET', path: '/items', headers: { authorization: `Bearer ${key}` }, query: {}, body: {} };

  return new Context(instance, { req }, { functionName: 'printed' });
}

/** An instance and a request's ctx whose usage, analytics and AI services have each run. */
async function usedWorld(t) {
  const wire = recordWire(t);
  const instance = await ownWorld({ docs: { [`users/${UID}`]: callerDoc(CALLER_KEY) } });
  const ctx = requestCtx(instance, CALLER_KEY);

  ctx.usage.addWhitelistKeys(SECRETS['whitelisted key']);
  await ctx.usage.read('saves');
  ctx.analytics.event('admin/initialized', {});
  await ctx.ai.request(AI_REQUEST);
  await instance.ai.request(AI_REQUEST);

  const keyed = wire.filter(({ url, authorization }) => url.pathname === '/v1/responses' && authorization === `Bearer ${SECRETS['AI key']}`);
  assert.strictEqual(keyed.length, 2, 'the premise: each AI service sent with the key it keeps');

  return { instance, ctx };
}

describe('the Omega instance: the export, initialize(), the members, the generators, the pipeline', () => {
  test('the-main-export-is-the-instance-and-Omega-its-constructor', async () => {
    assert.strictEqual(typeof omega.Omega, 'function', 'the class rides the export by name');
    assert.strictEqual(omega instanceof omega.Omega, true, 'the export is an instance of it');
    assert.strictEqual(omega.constructor, omega.Omega);
    assert.strictEqual(typeof omega.initialize, 'function');
  });

  test('initialize-is-synchronous-and-returns-the-instance', async () => {
    const instance = new omega.Omega();
    const returned = bootOmega(instance);

    // Compared as a boolean: a failed compare of an instance prints the env it runs on
    assert.strictEqual(returned === instance, true, 'initialize() hands the same instance back');
    assert.strictEqual(typeof returned.then, 'undefined', 'and not a promise: Firebase reads the exports at module load');
  });

  test('the-booted-instance-carries-the-core-and-the-process-services', async () => {
    const instance = fresh();
    const members = ['config', 'env', 'logger', 'version', 'cwd', 'project', 'package', 'firebase', 'functions', 'handlers', 'utilities', 'email', 'ai'];

    for (const member of members) {
      assert.notStrictEqual(instance[member], undefined, `omega.${member} is set`);
    }

    assert.strictEqual(typeof instance.storage, 'function', 'omega.storage(options) is a method');
    assert.strictEqual(typeof instance.routes.run, 'function', 'omega.routes.run(name, { req, res }, options) is the route entry');
    assert.strictEqual(typeof instance.events.run, 'function', 'omega.events.run(name, payload) is the event entry');
    assert.strictEqual(typeof instance.config.resolved, 'object', 'config.resolved rides the config');
    assert.strictEqual(typeof instance.firebase.admin.initializeApp, 'function', 'firebase.admin is the Admin SDK');
    assert.strictEqual('app' in instance.firebase, true, 'firebase.app is declared');
    assert.strictEqual(typeof instance.firebase.functions.identity.beforeUserCreated, 'function', 'firebase.functions is the v2 SDK in firebase mode');
    assert.deepStrictEqual(Object.keys(instance.functions), [], 'the test runner wires no Cloud Functions');
  });

  test('an-instance-that-never-booted-mints-ids', () => {
    assert.match(new omega.Omega().utilities.randomId(), /^[A-Za-z0-9]{14}$/);
  });

  test('case-119-runnerHost-skips-the-wiring-and-sentry-and-without-it-the-functions-are-wired', async (t) => {
    const hosted = bootOmega();

    assert.deepStrictEqual(Object.keys(hosted.functions), [], 'runnerHost wires no Cloud Functions');
    assert.strictEqual(hosted.options.sentry, false, 'runnerHost defaults sentry off');
    assert.strictEqual(hosted.sentry, null, 'and starts no Sentry');
    assert.strictEqual(hosted.firebase.app, null, 'runnerHost skips the Firebase init');

    const full = bootFull(t, { uniqueAppName: FULL_BOOT_APP });

    assert.ok(Object.keys(full.functions).includes('omega_api'), 'the full boot wires the Cloud Functions');
    assert.strictEqual(full.options.sentry, true, 'and leaves sentry on by default');
    assert.strictEqual(full.firebase.app.name, FULL_BOOT_APP, 'and runs the Firebase init');
  });

  test('a-boot-records-the-project-alone-in-the-brand-list', async () => {
    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-instance-home-') });

    bootOmega(undefined, { env });
    const registry = readRegistry({ env });

    assert.deepStrictEqual(Object.keys(registry), ['omega-backend-fixture'], 'the project\'s line alone');
    assert.strictEqual(registry['omega-backend-fixture'].root, FIXTURE_DIR, 'the project\'s line points at the project');
  });

  test('a-boot-in-the-function-scan-records-no-brand', async () => {
    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-instance-home-'), FUNCTIONS_CONTROL_API: 'true' });

    bootOmega(undefined, { env });

    assert.deepStrictEqual(Object.keys(readRegistry({ env })), [], 'the scan lists functions and records no brand line');
  });

  test('each-service-has-one-name-on-the-instance-and-no-alias', async () => {
    const instance = fresh();

    for (const member of ['libraries', '_internal', 'interface', 'install', 'debug', 'init', 'RouteContext', 'Middleware', 'Utilities', 'User', 'Email', 'AI']) {
      assert.strictEqual(instance[member], undefined, `there is no omega.${member}`);
    }

    assert.strictEqual(instance.run, undefined, 'omega.run is omega.routes.run now, no alias');
    assert.strictEqual(instance.runEvent, undefined, 'omega.runEvent is omega.events.run now, no alias');
    assert.strictEqual(omega.Omega.config, undefined, 'no static config');
    assert.strictEqual(omega.Omega.require, undefined, 'no static require: omega.require is the one');
    assert.strictEqual(typeof instance.require, 'function');
  });

  test('routes-run-answers-the-payload-req-on-its-res-through-the-pipeline', async () => {
    const instance = fresh();
    const routesDir = writeTree({
      'items/get.js': 'export default async ({ ctx, omega, data }) => ctx.respond({ brand: omega.config.brand.id, path: ctx.request.path, data });\n',
    }, 'omega-instance-routes-');
    const serve = (options) => serveOnce((req, res) => instance.routes.run('items', { req, res }, { routesDir, ...options }), '/items?size=3');

    const answer = await serve({ validate: false });

    assert.strictEqual(answer.status, 200, `the route answers on the payload's res: ${answer.text}`);
    assert.deepStrictEqual(JSON.parse(answer.text), {
      brand: instance.config.brand.id,
      path: '/items',
      data: { size: '3' },
    }, 'the named route ran on this instance, with the payload\'s req');

    // The options are the pipeline's: left on, `validate` wants the schema this route never had
    const validated = await serve();

    assert.notStrictEqual(validated.status, 200, 'without the option the same request is refused');
    assert.match(validated.text, /Unable to resolve schema items/, 'by the step the option turns off');
  });

  test('routes-run-without-both-req-and-res-throws-by-name', () => {
    const instance = fresh();
    const req = { path: '/items' };

    assert.throws(() => instance.routes.run('items', { req }), { message: /omega\.routes\.run\('items', \{ req, res \}\) needs both req and res/ }, 'a missing res throws by name');
    assert.throws(() => instance.routes.run('items'), { message: /needs both req and res/ }, 'and so does a missing payload');
  });

  test('User-mints-ids-with-the-backend-generators-once-booted', async () => {
    fresh();

    const { uuid, randomId, apiKey } = User.generators;

    assert.match(uuid(), UUID_V4, 'uuid is a v4 uuid');
    assert.match(randomId(), RANDOM_ID_8, 'randomId is an 8-char alphanumeric id');
    assert.match(apiKey(), API_KEY, 'apiKey is a uid-generator token');

    const user = new User();

    assert.match(user.api.clientId, UUID_V4, 'a new account mints its clientId');
    assert.match(user.api.privateKey, API_KEY, 'and its privateKey');
  });

  test('the-pipeline-is-one-ordered-list-of-named-steps', async () => {
    assert.deepStrictEqual(pipeline.STEPS.map((step) => step.name), [
      'guardRoutePath',
      'guardDevOnly',
      'resolveOptions',
      'parseMultipart',
      'logRequest',
      'wakeup',
      'loadHandler',
      'authenticate',
      'attachUsage',
      'logUser',
      'attachAnalytics',
      'resolveData',
      'trim',
      'sanitize',
      'runHandler',
    ]);
  });

  test('the-url-of-a-local-request-names-the-host-it-went-straight-to-and-the-function-or-the-address-asked-through-hosting', async () => {
    // The stack's own functions port is another than the one the request came in on
    const instance = bootOmega(undefined, { resourceZone: 'europe-west1', env: ownEnv({ OMEGA_ENVIRONMENT: 'testing', OMEGA_FUNCTIONS_PORT: '5021' }) });
    instance.project.projectId = 'acme-app';

    const asked = async (request) => JSON.parse((await serveOnce((req, res) => {
      const { url } = new Context(instance, { req, res }, { functionName: 'essays' }).request;
      res.json({ port: req.socket.localPort, url });
    }, request)).text);

    const straight = await asked('/');
    assert.strictEqual(straight.url, `http://127.0.0.1:${straight.port}/acme-app/europe-west1/essays`);

    const hosted = await asked({ path: '/omega/essays', headers: { 'x-forwarded-host': 'localhost:5002' } });
    assert.strictEqual(hosted.url, 'http://localhost:5002/omega/essays');
  });

  test('getApiUrl-on-a-default-Pages-host-is-the-project-functions-address', async () => {
    const instance = bootOmega();
    instance.config.brand.url = 'https://ian.github.io/site';
    instance.project.projectId = 'omegajs-playground';

    assert.strictEqual(instance.getApiUrl('production'), 'https://us-central1-omegajs-playground.cloudfunctions.net/omega_api');
  });

  test('getParentApiUrl-of-a-Pages-company-is-the-parent-project-functions-address', async () => {
    const instance = bootOmega();
    instance.project.projectId = 'own-project';
    instance.config.company = { ...instance.config.company, id: 'ian-co', url: 'https://ian.github.io/ian-co-web', cloud: { config: { projectId: 'ian-co-prod' } } };

    assert.strictEqual(instance.getParentApiUrl(), 'https://us-central1-ian-co-prod.cloudfunctions.net/omega_api');
  });

  test('getParentApiUrl-of-a-Pages-company-keeps-the-default-region-whatever-this-backend-runs-in', async () => {
    const instance = bootOmega(undefined, { resourceZone: 'europe-west1' });
    instance.config.company = { ...instance.config.company, id: 'ian-co', url: 'https://ian.github.io/ian-co-web', cloud: { config: { projectId: 'ian-co-prod' } } };

    assert.strictEqual(instance.project.resourceZone, 'europe-west1', 'this sub-brand\'s own backend runs in another region');
    assert.strictEqual(instance.getParentApiUrl(), 'https://us-central1-ian-co-prod.cloudfunctions.net/omega_api', 'the parent\'s region is unknown here, so the default one stands');
  });

  test('getParentApiUrl-of-a-Pages-brand-that-is-its-own-parent-runs-in-its-own-region', async () => {
    const instance = bootOmega(undefined, { resourceZone: 'europe-west1' });
    instance.config.company = { ...instance.config.company, id: 'self', url: 'https://ian.github.io/ian-co-web', cloud: { config: { projectId: 'ian-co-prod' } } };

    assert.strictEqual(instance.isParent(), true, 'this brand is its own parent');
    assert.strictEqual(instance.getParentApiUrl(), 'https://europe-west1-ian-co-prod.cloudfunctions.net/omega_api', 'its own region is known, so it stands');
  });

  test('getParentApiUrl-of-a-company-on-an-owned-host-is-its-api-subdomain', async () => {
    const instance = bootOmega();
    instance.config.company = { ...instance.config.company, id: 'ian-co', url: 'https://ian-co.test', cloud: { config: { projectId: 'ian-co-prod' } } };

    assert.strictEqual(instance.getParentApiUrl(), 'https://api.ian-co.test');
  });

  test('getParentApiUrl-of-a-Pages-company-with-no-project-id-is-empty', async () => {
    const instance = bootOmega();
    instance.project.projectId = 'own-project';
    instance.config.company = { ...instance.config.company, id: 'ian-co', url: 'https://ian.github.io/ian-co-web', cloud: { config: {} } };

    assert.strictEqual(instance.getParentApiUrl(), '', 'never api.ian.github.io, a host nobody serves, and never this brand\'s own project');
  });
});

describe('a printed instance or ctx shows its summary, never a secret', () => {
  test('a-printed-instance-or-ctx-never-shows-the-env-it-runs-on', async () => {
    const MARKER = 'marker-only-the-env-holds';
    const instance = bootOmega(undefined, { env: ownEnv({ GH_TOKEN: MARKER }) });

    // Booleans alone: a failure must not print what this case guards
    assert.strictEqual(instance.env.get('GH_TOKEN') === MARKER, true, 'the instance runs on that env');
    assert.strictEqual(printed(instance).includes(MARKER), false, 'a printed instance holds no env value');
    assert.strictEqual(printed(new Context(instance, {}, { functionName: 'printed' })).includes(MARKER), false, 'nor does a printed ctx');
  });

  test('a-ctx-whose-services-ran-prints-no-secret-at-full-depth', async (t) => {
    const { ctx } = await usedWorld(t);

    assertHides(printed(ctx), SECRETS, 'a printed ctx');
  });

  test('the-instance-behind-that-ctx-prints-no-secret-at-full-depth', async (t) => {
    const { instance } = await usedWorld(t);

    assertHides(printed(instance), SECRETS, 'a printed instance');
  });

  test('usage-analytics-and-ai-printed-alone-show-no-secret', async (t) => {
    const { ctx } = await usedWorld(t);

    assertHides(printed(ctx.usage), SECRETS, 'a printed ctx.usage');
    assertHides(printed(ctx.analytics), SECRETS, 'a printed ctx.analytics');
    assertHides(printed(ctx.ai), SECRETS, 'a printed ctx.ai');
  });

  test('a-printed-ctx-never-shows-the-credentials-its-request-carries', async () => {
    const instance = bootOmega();
    const credentials = {
      'Authorization header': 'marker-bearer-token-q7',
      'omega-admin-key header': SECRETS['admin key'],
      'session cookie': 'marker-session-cookie-q7',
      'key in the address': 'marker-query-key-q7',
    };
    let text = null;

    // Node's own request, its headers as the wire carried them
    await serveOnce((req, res) => {
      text = printed(new Context(instance, { req, res }, { functionName: 'printed' }));
      res.end();
    }, {
      path: `/items?key=${credentials['key in the address']}`,
      headers: {
        authorization: `Bearer ${credentials['Authorization header']}`,
        'omega-admin-key': credentials['omega-admin-key header'],
        cookie: `__session=${credentials['session cookie']}; theme=dark`,
      },
    });

    assert.strictEqual(typeof text, 'string', 'the ctx was printed');
    assertHides(text, credentials, 'a printed ctx');
  });

  test('a-printed-ctx-never-shows-its-callers-private-key-or-linked-token-and-names-the-uid', async () => {
    const connections = { github: { 4242: { type: 'oauth', token: { access_token: LINKED_TOKEN, token_type: 'bearer' } } } };
    const instance = await ownWorld({ docs: { [`users/${UID}`]: callerDoc(CALLER_KEY, { connections }) } });
    const ctx = requestCtx(instance, CALLER_KEY);

    await ctx.authenticate();

    // The premise: the caller's own document is the one signed in
    assert.strictEqual(ctx.user.api.privateKey === CALLER_KEY, true, 'the caller holds the private key');
    assert.strictEqual(ctx.user.connections.github[4242].token.access_token === LINKED_TOKEN, true, 'and the linked account\'s token');

    const text = printed(ctx);

    assertHides(text, { 'private key': CALLER_KEY, 'linked account\'s token': LINKED_TOKEN }, 'a printed ctx');
    assert.strictEqual(text.includes(UID), true, 'a printed ctx names its caller by uid');
  });

  test('a-ctx-or-instance-inside-another-object-or-on-an-error-shows-no-secret', async (t) => {
    const { instance, ctx } = await usedWorld(t);
    const error = Object.assign(new Error('printed'), { ctx, omega: instance });

    assertHides(printed({ ctx, omega: instance }), SECRETS, 'a printed object holding both');
    assertHides(printed(error), SECRETS, 'a printed error carrying both');
    assertHides(JSON.stringify({ ctx, omega: instance }), SECRETS, 'a stringified object holding both');
    assertHides(JSON.stringify(error), SECRETS, 'a stringified error carrying both');
  });

  test('json-stringify-of-a-ctx-or-instance-answers-its-summary', async (t) => {
    const { instance, ctx } = await usedWorld(t);
    const ctxSummary = JSON.parse(JSON.stringify(ctx));
    const omegaSummary = JSON.parse(JSON.stringify(instance));

    assert.deepStrictEqual(Object.keys(ctxSummary).filter((key) => !CTX_SUMMARY.includes(key)), [], 'a ctx stringifies to its summary alone');
    assert.strictEqual(ctxSummary.uid, UID, 'naming the signed-in caller');
    assert.strictEqual(ctxSummary.method, 'GET', 'and the request\'s method');

    assert.deepStrictEqual(Object.keys(omegaSummary).filter((key) => !OMEGA_SUMMARY.includes(key)), [], 'an instance stringifies to its summary alone');
    assert.strictEqual(omegaSummary.brand, 'omega-backend-fixture', 'naming the brand by its id');
    assert.strictEqual(omegaSummary.cwd, FIXTURE_DIR, 'and the folder it runs in');
    assert.strictEqual(omegaSummary.version, instance.version, 'and its version');
    assert.strictEqual(omegaSummary.project, instance.project.projectId, 'and the project by its id');
  });

  test('a-ctx-for-somebody-else-prints-that-account\'s-id-and-nothing-new', async (t) => {
    const { ctx } = await usedWorld(t);
    const other = ctx.forUser('ada-lovelace');

    assert.deepStrictEqual(JSON.parse(JSON.stringify(other)), { ...JSON.parse(JSON.stringify(ctx)), uid: 'ada-lovelace' });
    assert.strictEqual(printed(other), printed(ctx).replace(UID, 'ada-lovelace'));
  });

  test('the-starting-line-of-an-openai-request-names-its-model-its-token-limit-and-the-callers-id-and-no-key-or-address', async (t) => {
    const ownKey = 'marker-key-of-the-request-q7';
    const wire = recordWire(t);
    const ctx = requestCtx(await ownWorld({ docs: { [`users/${UID}`]: callerDoc(CALLER_KEY) } }), CALLER_KEY);
    await ctx.authenticate();
    const calls = captureConsole(t, ['log'], { raw: true });

    await ctx.ai.request({ ...AI_REQUEST, log: true, apiKey: ownKey, model: 'gpt-5-nano', maxTokens: 321 });

    const starting = calls.log.find((args) => args.includes('Starting'));
    assert.strictEqual(wire.some(({ authorization }) => authorization === `Bearer ${ownKey}`), true, 'the premise: the request sent with its own key');
    assert.ok(starting, 'the request has its line');
    // Past the front, which names the caller too
    const said = printed(starting.slice(1));
    assert.deepStrictEqual(['gpt-5-nano', '321', UID].filter((part) => !said.includes(part)), []);
    assertHides(said, { 'request\'s own key': ownKey, 'private key': CALLER_KEY, 'address': 'caller@test.dev', ...SECRETS }, 'the starting line');
  });

  test('an-instance-never-initialized-prints-and-stringifies-without-throwing', async () => {
    const instance = new omega.Omega();

    assert.doesNotThrow(() => printed(instance), 'util.inspect of a bare instance');
    assert.doesNotThrow(() => JSON.stringify(instance), 'JSON.stringify of a bare instance');
  });

  test('the-services-still-read-the-secrets-a-print-hides', async (t) => {
    const adminKey = SECRETS['admin key'];
    const instance = await ownWorld({ docs: { [`users/${UID}`]: callerDoc(adminKey, { usage: { saves: { monthly: 1, daily: 1 } } }) } });
    const left = await requestCtx(instance, adminKey).usage.consume('saves');

    assert.strictEqual(left.used, 2, 'the admin key\'s caller, past the plan\'s limit, is counted and never refused');

    const wire = recordWire(t);
    const production = await ownWorld({ env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined } });
    const sentWithSecret = () => wire.some(({ url }) => url.searchParams.get('api_secret') === SECRETS['analytics secret']);

    new Context(production, {}, { functionName: 'printed' }).analytics.forUser(UID).event('admin/initialized', {});

    await t.waitFor(() => assert.strictEqual(sentWithSecret(), true, 'the copy forUser() makes sends with the secret'), { timeout: SPAWN_TIMEOUT });
  });
});
