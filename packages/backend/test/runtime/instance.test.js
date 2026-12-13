/**
 * Test: the package's main export, the Omega instance, and what initialize()
 * leaves on it
 *
 * The consumer contract is one line and one export:
 *
 *   const omega = require('@omega.js/backend'); omega.initialize({ ... });
 *   module.exports = omega.functions;
 *
 * so what this file pins is exactly what a consumer leans on: the main export
 * IS the instance (a consumer never writes `new`), initialize() is synchronous
 * and hands the instance back, the instance carries the core and the process
 * services, `User` mints its ids with the backend's generators once booted,
 * and the request pipeline is one ordered list of named steps.
 *
 * Every boot is a FRESH `new Omega()` against the bundled fixture (with
 * `runnerHost`, as the runner boots), never the singleton, so the file runs
 * with or without an emulator and never disturbs the runner's instance. The
 * one full boot (no `runnerHost`) signs in with a generated service account
 * under its own app name, so it never touches the runner's default app.
 */
const crypto = require('node:crypto');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const omega = require('../../dist/omega/index.js');
const pipeline = require('../../dist/omega/pipeline.js');
const { User } = require('../../dist/omega/helpers/account.js');
const { bootOmega, FIXTURE_DIR } = require('../lib/_boot-omega.js');
const { readRegistry } = require('../../dist/vendor/config/index.js');
const { takeScratchHome } = require('../../dist/vendor/devkit/test/scratch-home.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, withEnv } = require('@omega.js/backend/test');

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RANDOM_ID_8 = /^[A-Za-z0-9]{8}$/;
const API_KEY = /^[A-Za-z0-9]{40,50}$/;

const FULL_BOOT_APP = 'omega-instance-full-boot';
// A local script's env: none of what sends the Firebase init to the managed-runtime branch, and
// development, since a testing process refuses the service account (GCLOUD_PROJECT off keeps console as is).
const LOCAL_SCRIPT_ENV = {
  GOOGLE_APPLICATION_CREDENTIALS: undefined,
  K_SERVICE: undefined,
  FUNCTION_TARGET: undefined,
  FUNCTIONS_EMULATOR: undefined,
  GCLOUD_PROJECT: undefined,
  OMEGA_ENVIRONMENT: 'development',
};

let booted = null;
const fresh = () => (booted = booted || bootOmega());

// Boot a fresh instance the way bootOmega does, with these options laid over its own.
function bootWith(overrides) {
  const instance = new omega.Omega();
  instance.initialize = (options) => omega.Omega.prototype.initialize.call(instance, { ...options, ...overrides });
  return bootOmega(instance);
}

// The boot a local script gets: no runnerHost, signed in with a generated service account.
function bootFull(dir) {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const projectId = JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId || 'demo-omega-instance';
  const serviceAccountPath = path.join(dir, 'service-account.json');
  jetpack.write(serviceAccountPath, { project_id: projectId, private_key: privateKey, client_email: `boot@${projectId}.iam.gserviceaccount.com` });

  return withEnv(LOCAL_SCRIPT_ENV, () => bootWith({ runnerHost: false, serviceAccountPath, uniqueAppName: FULL_BOOT_APP }));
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

    assert.strictEqual(returned, instance, 'initialize() hands the same instance back');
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
    assert.strictEqual(typeof instance.firebase.functions.runWith, 'function', 'firebase.functions is the SDK in firebase mode');
    assert.deepStrictEqual(Object.keys(instance.functions), [], 'the test runner wires no Cloud Functions');
  });

  test('case-119-runnerHost-skips-the-wiring-and-sentry-and-without-it-the-functions-are-wired', async () => {
    const hosted = bootWith({ runnerHost: true });

    assert.deepStrictEqual(Object.keys(hosted.functions), [], 'runnerHost wires no Cloud Functions');
    assert.strictEqual(hosted.options.sentry, false, 'runnerHost defaults sentry off');
    assert.strictEqual(hosted.sentry, null, 'and starts no Sentry');
    assert.strictEqual(hosted.firebase.app, null, 'runnerHost skips the Firebase init');

    let full = null;

    try {
      full = bootFull(mkTmp('omega-instance-boot-'));

      assert.ok(Object.keys(full.functions).includes('omega_api'), 'the full boot wires the Cloud Functions');
      assert.strictEqual(full.options.sentry, true, 'and leaves sentry on by default');
      assert.strictEqual(full.firebase.app.name, FULL_BOOT_APP, 'and runs the Firebase init');
    } finally {
      if (full && full.firebase.app) await full.firebase.app.delete();
    }
  });

  test('a-boot-records-the-project-in-the-brand-list-and-never-the-framework-templates', async (t) => {
    t.after(takeScratchHome());

    bootOmega();
    const registry = readRegistry();

    assert.deepStrictEqual(Object.keys(registry), ['omega-backend-fixture'], 'the project\'s line, and no `my-app` line for the framework\'s templates');
    assert.strictEqual(registry['omega-backend-fixture'].root, FIXTURE_DIR, 'the project\'s line points at the project');
  });

  test('a-boot-in-the-function-scan-records-no-brand', async (t) => {
    t.after(takeScratchHome());

    await withEnv({ FUNCTIONS_CONTROL_API: 'true' }, () => {
      bootOmega();

      assert.deepStrictEqual(Object.keys(readRegistry()), [], 'the scan lists functions and records no brand line');
    });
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

  test('routes-run-hands-the-payload-req-and-res-to-the-pipeline', async () => {
    const instance = fresh();
    const req = { path: '/items' };
    const res = {};
    const original = pipeline.run;
    let received = null;

    // The pipeline module is the one the instance calls through, so its run
    // is swapped for the call only and restored after
    pipeline.run = (...args) => { received = args; return 'piped'; };

    try {
      const returned = instance.routes.run('items', { req, res }, { validate: false });

      assert.strictEqual(returned, 'piped', 'the pipeline\'s answer comes back');
      assert.deepStrictEqual(received, [instance, 'items', req, res, { validate: false }], 'the instance, the name, the payload\'s req and res, the options');
      assert.strictEqual(received[2], req, 'the same req');
      assert.strictEqual(received[3], res, 'the same res');
    } finally {
      pipeline.run = original;
    }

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
    const instance = bootWith({ resourceZone: 'europe-west1' });
    instance.config.company = { ...instance.config.company, id: 'ian-co', url: 'https://ian.github.io/ian-co-web', cloud: { config: { projectId: 'ian-co-prod' } } };

    assert.strictEqual(instance.project.resourceZone, 'europe-west1', 'this sub-brand\'s own backend runs in another region');
    assert.strictEqual(instance.getParentApiUrl(), 'https://us-central1-ian-co-prod.cloudfunctions.net/omega_api', 'the parent\'s region is unknown here, so the default one stands');
  });

  test('getParentApiUrl-of-a-Pages-brand-that-is-its-own-parent-runs-in-its-own-region', async () => {
    const instance = bootWith({ resourceZone: 'europe-west1' });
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
